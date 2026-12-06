"""CAD CPU budget; Windows enforces one shared limit across all worker trees."""
import ctypes
import os
import threading
import time


def cpus_from_quota(quota, period):
    """Whole CPUs from a cgroup quota and period, or None if unlimited/unusable."""
    if quota is None or period is None or quota <= 0 or period <= 0:
        return None
    return max(1, (int(quota) + int(period) // 2) // int(period))


def parse_cgroup_max(text):
    """Parse cgroup v2 cpu.max ('quota period' or 'max period')."""
    parts = str(text).split()
    if len(parts) < 2 or parts[0] == 'max':
        return None
    try:
        return cpus_from_quota(int(parts[0]), int(parts[1]))
    except ValueError:
        return None


def _cgroup_cpu_quota():
    try:
        with open('/sys/fs/cgroup/cpu.max', encoding='ascii') as fh:
            value = parse_cgroup_max(fh.read())
        if value is not None:
            return value
    except OSError:
        pass
    try:
        with open('/sys/fs/cgroup/cpu/cpu.cfs_quota_us', encoding='ascii') as fh:
            quota = int(fh.read())
        with open('/sys/fs/cgroup/cpu/cpu.cfs_period_us', encoding='ascii') as fh:
            period = int(fh.read())
        return cpus_from_quota(quota, period)
    except (OSError, ValueError):
        return None


def available_cpus():
    """CPUs this process may actually use, not the host's total.

    An integer CADSI_CPUS or STEVE_AVAILABLE_CPUS (1 or more) wins, so a
    container can pin the count to its instance size. Otherwise the cgroup
    CPU quota is used when one is set, then the process affinity mask, then
    os.cpu_count().
    """
    for key in ('CADSI_CPUS', 'STEVE_AVAILABLE_CPUS'):
        raw = os.environ.get(key, '').strip()
        if not raw:
            continue
        try:
            value = int(raw)
        except ValueError:
            continue
        if value >= 1:
            return value
    quota = _cgroup_cpu_quota()
    if quota is not None:
        return quota
    try:
        n = len(os.sched_getaffinity(0))
        if n >= 1:
            return n
    except (AttributeError, OSError):
        pass
    return os.cpu_count() or 1


def host_memory():
    if os.name == 'nt':
        class Memory(ctypes.Structure):
            _fields_ = [('length', ctypes.c_ulong), ('load', ctypes.c_ulong)] + [
                (key, ctypes.c_ulonglong) for key in ('total', 'available', 'page_total', 'page_available', 'virtual_total', 'virtual_available', 'extended')]
        value = Memory()
        value.length = ctypes.sizeof(value)
        if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(value)):
            return value.total
    else:
        try:
            return os.sysconf('SC_PHYS_PAGES') * os.sysconf('SC_PAGE_SIZE')
        except (ValueError, OSError, AttributeError):
            pass
    return 8 * 1024**3


class CpuBudget:
    def __init__(self, percent=80):
        self.lock = threading.RLock()
        self.percent = percent
        self.cpus = available_cpus()
        self.memory = host_memory()
        self.job = None
        self.error = ''
        self.sample = None

    @property
    def capacity(self):
        # Reserve at least half the machine's RAM, allowing 1 GiB per worker.
        # This is a scheduling estimate, not a hard per-model memory limit.
        return max(1, min(self.cpus * self.percent // 100, self.memory // (2 * 1024**3)))

    def configure(self, percent):
        if isinstance(percent, bool) or not isinstance(percent, int) or not 10 <= percent <= 100:
            raise ValueError('CPU budget must be a whole percentage between 10 and 100.')
        with self.lock:
            if os.name == 'nt':
                import win32job
                if self.job is None:
                    self.job = win32job.CreateJobObject(None, '')
                    limits = win32job.QueryInformationJobObject(self.job, win32job.JobObjectExtendedLimitInformation)
                    limits['BasicLimitInformation']['LimitFlags'] = win32job.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                    win32job.SetInformationJobObject(self.job, win32job.JobObjectExtendedLimitInformation, limits)
                # pywin32 does not expose JobObjectCpuRateControlInformation (15).
                class Rate(ctypes.Structure):
                    _fields_ = [('flags', ctypes.c_ulong), ('rate', ctypes.c_ulong)]
                api = ctypes.WinDLL('kernel32', use_last_error=True)
                api.SetInformationJobObject.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_ulong]
                api.SetInformationJobObject.restype = ctypes.c_int
                rate = Rate(0x1 | 0x4, percent * 100)  # ENABLE | HARD_CAP
                if not api.SetInformationJobObject(int(self.job), 15, ctypes.byref(rate), ctypes.sizeof(rate)):
                    raise ctypes.WinError(ctypes.get_last_error())
            self.percent = percent

    def attach(self, process):
        with self.lock:
            if self.job is None:
                self.configure(self.percent)
            if self.job is not None:
                import win32job
                win32job.AssignProcessToJobObject(self.job, process)

    def status(self):
        usage = None
        with self.lock:
            if self.job is not None:
                import win32job
                info = win32job.QueryInformationJobObject(self.job, win32job.JobObjectBasicAccountingInformation)
                now = time.monotonic()
                seconds = (info['TotalKernelTime'] + info['TotalUserTime']) / 10_000_000
                if self.sample and now > self.sample[0]:
                    usage = round(max(0, (seconds - self.sample[1]) / (now - self.sample[0]) / self.cpus * 100), 1)
                self.sample = now, seconds
        return {'cpu_percent': self.percent, 'logical_cpus': self.cpus, 'memory_gib': round(self.memory / 1024**3),
                'capacity': self.capacity, 'cpu_usage_percent': usage,
                'enforcement': 'windows_job' if self.job is not None else 'concurrency'}

    def close(self):
        with self.lock:
            if self.job is not None:
                self.job.Close()
                self.job = None
