import { Fragment, useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore, type WheelEvent } from 'react';
import { flushSync } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronDown } from 'lucide-react';
import clsx from 'clsx';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger, Tip } from '@/ui';
import { useApp, type AppState, type DesignTab, type Workspace } from '@/state/store';
import { availability, command, commands, isRemoved, menuCommandIds, menuKey, SEP, switchedOff, tidySeparators, RIBBONS, SKETCH_RIBBON, drawingRibbon, motionRibbon, sceneRibbon, sheetMetalRibbon, surfaceRibbon, type Command, type IconType, type RibbonGroup } from '@/commands';
import { shownTab } from '@/state/designTab';
import { displayShortcut } from '@/lib/format';
import { useCommandEpoch } from '@/commandEpoch';
import styles from './Ribbon.module.css';
import ExportMenuItems from './ExportMenu';
import { HIGH } from '@/ribbonPriority';
import { fitWithHysteresis, liftOrder, pickQuick, type FitGroup, type FitResult } from '@/ribbonMenus';
import { commandUse, togglePin, useCommandUse, PIN_LIMIT, type CommandUse } from '@/state/commandUse';
import { toast } from '@/state/store';

/** Right-click on a ribbon button or dropdown row: pin it to (or unpin it from) the ribbon's Pinned slot. */
export function pinFromRibbon(id: string) {
  const pinned = commandUse().pinned.includes(id);
  if (!togglePin(id)) { toast('info', 'The Pinned slot is full', `Unpin one first (up to ${PIN_LIMIT}).`); return; }
  toast('info', pinned ? `Unpinned ${command(id).label}` : `Pinned ${command(id).label}`, pinned ? undefined : 'It stays on the ribbon. Right-click it again to unpin.');
}

function useCommandState(cmd: Command) {
  useCommandEpoch((epoch) => epoch.n);   // Availability that reads a workspace's own store (commandEpoch.ts).
  return useApp((state: AppState) => {
    const available = availability(cmd, state);
    return `${available === true ? '1' : available}|${cmd.active?.(state) ? 1 : 0}`;
  });
}

function RibbonButton({ id }: { id: string }) {
  const cmd = command(id);
  const [available, active] = useCommandState(cmd).split('|');
  const enabled = available === '1';
  const Icon = cmd.icon;
  return (
    <Tip label={cmd.label} description={cmd.description} shortcut={displayShortcut(cmd.shortcut)} reason={enabled ? undefined : available}>
      <button
        type="button"
        className={styles.button}
        data-command={cmd.id}
        data-active={active === '1' || undefined}
        data-soon={cmd.soon ? true : undefined}
        aria-disabled={!enabled}
        aria-pressed={cmd.active ? active === '1' : undefined}
        onClick={() => enabled && cmd.run()}
        onContextMenu={(event) => { event.preventDefault(); pinFromRibbon(cmd.id); }}
      >
        <span className={styles.icon}>
          <Icon size={20} strokeWidth={1.55} />
          {cmd.soon && <span className={styles.soonDot} />}
        </span>
        <span className={styles.label}>{cmd.short ?? cmd.label}</span>
      </button>
    </Tip>
  );
}

function RibbonMenu({ menu, label, icon: Icon, items: all, show }: { menu: string; label: string; icon: IconType; items: string[]; show?: RibbonGroup['show'] }) {
  useCommandEpoch((epoch) => epoch.n);
  // The group's per-button visibility applies inside its dropdowns too (e.g. only the boundaries a study's physics takes).
  const mask = useApp((state) => all.map((id) => (id === SEP || !show || show(id, state) ? '1' : '0')).join(''));
  const items = tidySeparators(all.filter((_, index) => mask[index] === '1'));
  const ids = menuCommandIds(items);
  const states = useApp((state) => ids.map((id) => availability(command(id), state)).join('|'));
  const availabilities = states.split('|');
  const availableOf = new Map(ids.map((id, index) => [id, availabilities[index]]));
  const anyEnabled = availabilities.some((value) => value === 'true');
  // A dropdown whose every tool is on the strip as a button (or hidden for this study) isn't drawn.
  if (!ids.length) return null;
  return (
    <Menu>
      <Tip label={label} description={anyEnabled ? undefined : availabilities[0]}>
        <MenuTrigger asChild>
          <button type="button" className={clsx(styles.button, styles.menuButton)} aria-disabled={!anyEnabled}>
            <span className={styles.icon}><Icon size={20} strokeWidth={1.55} /></span>
            <span className={styles.label}>{label}<ChevronDown size={10} strokeWidth={2.2} /></span>
          </button>
        </MenuTrigger>
      </Tip>
      <MenuContent>
        {menu === 'export' ? <ExportMenuItems /> : items.map((id, index) => {
          if (id === SEP) return <MenuSeparator key={`sep${index}`} />;
          const cmd = command(id);
          const ItemIcon = cmd.icon;
          const available = availableOf.get(id);
          return (
            <MenuItem key={id} command={id} onContextMenu={(event) => { event.preventDefault(); pinFromRibbon(id); }} icon={<ItemIcon size={15} />} disabled={available !== 'true'} hint={cmd.soon ? 'Soon' : undefined} onSelect={cmd.run}>
              {cmd.label}
            </MenuItem>
          );
        })}
      </MenuContent>
    </Menu>
  );
}

type GroupItem = RibbonGroup['items'][number];

/** The group's buttons, without those its per-button mask hides. */
const shownItems = (group: RibbonGroup, hidden: string) => group.items.filter((_, i) => hidden[i] !== '0');
const commandIds = (items: GroupItem[]) => items.flatMap((item) => (typeof item === 'string' ? [item] : menuCommandIds(item.items)));
const groupIcon = (group: RibbonGroup): IconType => {
  if (group.icon) return group.icon;
  const first = group.items[0];
  return typeof first === 'string' ? command(first).icon : first.icon;
};

/**
 * A group folded into one button (its title and icon) that opens a menu of the group's commands: icons, labels,
 * shortcuts, "Soon" hints, why a command is unavailable, and a check on the active ones. The button is marked active
 * while one of them is (e.g. Section on), and tagged data-group / data-collapsed.
 */
function GroupMenu({ group, hidden }: { group: RibbonGroup; hidden: string }) {
  const inner = useApp((state) => (group.show ? group.items.map((item) => (typeof item === 'string' ? '' : item.items.map((id) => (id === SEP || group.show!(id, state) ? '1' : '0')).join(''))).join('|') : ''));
  const masks = inner.split('|');
  const items = shownItems(group, hidden).map((item) => (typeof item === 'string' || !group.show ? item
    : { ...item, items: tidySeparators(item.items.filter((_, at) => masks[group.items.indexOf(item)]?.[at] !== '0')) })).filter((item) => typeof item === 'string' || item.items.length > 0);
  const ids = commandIds(items);
  useCommandEpoch((epoch) => epoch.n);
  // One string per state change: "1" or the reason, then the active flag, per command.
  const states = useApp((state) => ids.map((id) => {
    const cmd = command(id);
    const available = availability(cmd, state);
    return `${available === true ? '1' : available}\u0001${cmd.active?.(state) ? 1 : 0}`;
  }).join('\u0002')).split('\u0002').map((value) => value.split('\u0001'));
  const stateOf = new Map(ids.map((id, index) => [id, { enabled: states[index][0] === '1', reason: states[index][0], active: states[index][1] === '1' }]));
  const anyEnabled = items.some((item) => (typeof item === 'string' ? stateOf.get(item)!.enabled : item.menu === 'export' || menuCommandIds(item.items).some((id) => stateOf.get(id)!.enabled)));
  const anyActive = ids.some((id) => stateOf.get(id)!.active);
  const Icon = groupIcon(group);
  const entry = (id: string) => {
    const cmd = command(id);
    const ItemIcon = cmd.icon;
    const { enabled, reason, active } = stateOf.get(id)!;
    return (
      <MenuItem key={id} command={id} onContextMenu={(event) => { event.preventDefault(); pinFromRibbon(id); }} icon={<ItemIcon size={15} />} disabled={!enabled} reason={enabled ? undefined : reason} checked={active}
        shortcut={displayShortcut(cmd.shortcut)} hint={cmd.soon ? 'Soon' : undefined} onSelect={() => { if (availability(cmd, useApp.getState()) === true) cmd.run(); }}>
        {cmd.label}
      </MenuItem>
    );
  };
  const summary = items.map((item) => (typeof item === 'string' ? command(item).short ?? command(item).label : item.label)).join(' · ');
  return (
    <Menu>
      <Tip label={group.title} description={summary}>
        <MenuTrigger asChild>
          <button type="button" className={clsx(styles.button, styles.menuButton)} data-group={group.title} data-collapsed=""
            data-active={anyActive || undefined} aria-disabled={!anyEnabled}>
            <span className={styles.icon}><Icon size={20} strokeWidth={1.55} /></span>
            <span className={styles.label}>{group.title}<ChevronDown size={10} strokeWidth={2.2} /></span>
          </button>
        </MenuTrigger>
      </Tip>
      <MenuContent className={styles.groupMenu}>
        {items.map((item, index) => {
          if (typeof item === 'string') return entry(item);
          const separator = index > 0 && <MenuSeparator />;
          if (item.menu === 'export') return <Fragment key={item.menu}>{separator}<ExportMenuItems label={item.label} /></Fragment>;
          return (
            <Fragment key={item.menu}>
              {separator}
              <MenuLabel>{item.label}</MenuLabel>
              {item.items.map((id, at) => (id === SEP ? <MenuSeparator key={`sep${at}`} /> : entry(id)))}
              {index < items.length - 1 && typeof items[index + 1] === 'string' && <MenuSeparator />}
            </Fragment>
          );
        })}
      </MenuContent>
    </Menu>
  );
}

/** One tool a dropdown gives up to the strip as its own button: which dropdown, which command. */
interface Step { menu: string; id: string }

/** A group's tools in the order they leave their dropdowns (fixed dropdowns such as Inspect never do; a compact group neither). */
function groupSteps(group: RibbonGroup, hidden: string, state: AppState): Step[] {
  if (group.compact) return [];
  return liftOrder(shownItems(group, hidden).flatMap((item) => (typeof item === 'string' || item.fixed || item.menu === 'export' ? []
    : [{ menu: item.menu, ids: menuCommandIds(item.items).filter((id) => !group.show || group.show(id, state)) }])));
}

function Group({ group, index, hidden, collapsed, lift, hide }: { group: RibbonGroup; index: number; hidden: string; collapsed: boolean; lift: Step[]; hide: Set<string> }) {
  const lifted = new Set(lift.map((step) => step.id));
  const shown = collapsed ? [] : shownItems(group, hidden).filter((item) => !(group.quick && typeof item === 'string' && hide.has(item)));
  if (group.quick && !collapsed && !shown.length) return null;
  return (
    <motion.div
      className={styles.group}
      data-group={group.title}
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.028, duration: 0.26, ease: [0.16, 1, 0.3, 1] }}
    >
      <div className={styles.items}>
        {collapsed ? <GroupMenu group={group} hidden={hidden} /> : shown.map((item) => typeof item === 'string'
          ? <RibbonButton key={item} id={item} />
          : (
            <Fragment key={item.menu}>
              {/* Tools that fit on the strip are one-click buttons; the dropdown keeps the rest. */}
              {item.items.filter((id) => lifted.has(id)).map((id) => <RibbonButton key={id} id={id} />)}
              <RibbonMenu menu={item.menu} label={item.label} icon={item.icon} items={tidySeparators(item.items.filter((id) => !lifted.has(id)))} show={group.show} />
            </Fragment>
          ))}
      </div>
      {/* A folded group's button already carries its title. */}
      <div className={styles.groupTitle}>{collapsed ? '' : group.title}</div>
    </motion.div>
  );
}

/** A ribbon button's footprint without its behaviour, for measuring (same classes, icon box and label). */
function Footprint({ label, chevron, menu }: { label: string; chevron?: boolean; menu?: string }) {
  return (
    <span className={clsx(styles.button, chevron && styles.menuButton)} data-menu-footprint={menu}>
      <span className={styles.icon} />
      <span className={styles.label}>{label}{chevron && <ChevronDown size={10} strokeWidth={2.2} />}</span>
    </span>
  );
}

/** A group as it would draw, expanded or folded, so its width can be read without drawing it in the ribbon. */
function GroupFootprint({ group, hidden, collapsed, steps }: { group: RibbonGroup; hidden: string; collapsed: boolean; steps: Step[] }) {
  return (
    <>
    <div className={styles.group} data-footprint={collapsed ? 'collapsed' : 'expanded'}>
      <div className={styles.items}>
        {collapsed ? <Footprint label={group.title} chevron /> : shownItems(group, hidden).map((item) => (typeof item === 'string'
          ? <Footprint key={item} label={command(item).short ?? command(item).label} />
          : <Footprint key={item.menu} menu={item.menu} label={item.label} chevron />))}
      </div>
      <div className={styles.groupTitle}>{collapsed ? '' : group.title}</div>
    </div>
    {/* Each tool a dropdown could give up to the strip, as the button it would become (measured one by one). */}
    {!collapsed && <div data-footprint="steps" style={{ display: 'flex', gap: 1, width: 'max-content' }}>{steps.map((step) => <Footprint key={step.id} label={command(step.id).short ?? command(step.id).label} />)}</div>}
    </>
  );
}

/**
 * A ribbon at least 1024 px wide folds groups, whatever the pointer (a touchscreen laptop's coarse one too); a narrower
 * one scrolls sideways, with its hidden ends faded. Phones have their own shell and no ribbon (phone/detect.ts).
 */
const DESKTOP = '(min-width: 1024px)';
const subscribeDesktop = (onChange: () => void) => {
  if (typeof matchMedia === 'undefined') return () => {};
  const query = matchMedia(DESKTOP);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
};
const isDesktop = () => typeof matchMedia !== 'undefined' && matchMedia(DESKTOP).matches;
const useDesktop = () => useSyncExternalStore(subscribeDesktop, isDesktop, () => false);

/** The ribbon for the current context: the sketch's while sketching; in Design, the top bar's tab (Solid, Sheet metal, Surface, Motion, Drawing or Animation). */
const blenderSceneRibbon: RibbonGroup[] = [
  {title:'Scene',priority:100,items:['create.source','blender.open','view.fit']},
  {title:'Render',priority:100,items:['blender.render']},
  {title:'Export',priority:100,items:['export.blend','export.source']},
];
/** The groups without the controls that aren't drawn now (turned-off exports; in Review mode, everything that changes the model). */
const drawn = (groups: RibbonGroup[]): RibbonGroup[] => groups.map((group) => ({
  ...group,
  items: group.items.flatMap((item): GroupItem[] => {
    if (typeof item === 'string') return isRemoved(item) ? [] : [item];
    if (item.menu === 'export') return [item];
    const items = tidySeparators(item.items.filter((id) => id === SEP || !isRemoved(id)));
    return items.length ? [{ ...item, items }] : [];
  }),
})).filter((group) => group.items.length > 0);
const ribbonFor = (state: { workspace: Workspace; designTab: DesignTab; blender:boolean }, sketching: boolean) => withQuick(drawn(ribbonLayout(state, sketching)), commandUse(), sketching);

const known = new Set(commands.map((cmd) => cmd.id));
/**
 * The Pinned / Recent slot, just before More (so the tool set's own buttons never shift): the commands this account
 * pinned, then up to two it used lately from this tool set's dropdowns or More. Nothing when both are empty.
 */
export function quickGroup(groups: RibbonGroup[], use: CommandUse, sketching: boolean): RibbonGroup | null {
  const top = new Set(groups.filter((group) => !group.compact).flatMap((group) => group.items.filter((item): item is string => typeof item === 'string')));
  const inRibbon = new Set(groups.flatMap((group) => commandIds(group.items)));
  const state = useApp.getState();
  const quick = pickQuick({ pinned: use.pinned, recent: use.recent, top, inRibbon, sketching,
    usable: (id) => known.has(id) && !switchedOff(command(id), state) && !isRemoved(id) });
  return quick && { ...quick, priority: HIGH, quick: true };
}
const withQuick = (groups: RibbonGroup[], use: CommandUse, sketching: boolean) => {
  const quick = quickGroup(groups, use, sketching);
  if (!quick) return groups;
  const at = groups.findIndex((group) => group.title === 'More');
  return at < 0 ? [...groups, quick] : [...groups.slice(0, at), quick, ...groups.slice(at)];
};
const ribbonLayout = (state: { workspace: Workspace; designTab: DesignTab; blender:boolean }, sketching: boolean) => {
  if (sketching) return SKETCH_RIBBON;
  if (state.workspace !== 'design') return RIBBONS[state.workspace];
  if (state.blender && state.designTab !== 'animation') return blenderSceneRibbon;
  return state.designTab === 'sheet' ? sheetMetalRibbon : state.designTab === 'surface' ? surfaceRibbon : state.designTab === 'motion' ? motionRibbon : state.designTab === 'drawing' ? drawingRibbon : state.designTab === 'animation' ? sceneRibbon : RIBBONS.design;
};

export default function Ribbon() {
  const workspace = useApp((state) => state.workspace);
  const blender = useApp((state)=>state.doc.kind==='blender');
  const designTab = useApp(shownTab);
  const sketching = useApp((state) => !!state.sketching && !state.sketching.choosing);
  // Review mode changes what is drawn (ribbonFor reads it): re-render when it flips.
  useApp((state) => state.reviewing);
  // Pinned and recent commands change the slot before More.
  const used = useCommandUse((state) => `${state.pinned.join(',')}|${state.recent.join(',')}`);
  const visibility = useApp((state) => ribbonFor({ workspace: state.workspace, designTab: shownTab(state), blender:state.doc.kind==='blender' }, sketching).map((group) => (group.visible ? (group.visible(state) ? 1 : 0) : 1)).join(''));
  // Per-button visibility, one mask per group ("1" shown, "0" hidden), so the ribbon re-renders only when it changes.
  const items = useApp((state) => ribbonFor({ workspace: state.workspace, designTab: shownTab(state), blender:state.doc.kind==='blender' }, sketching).map((group) => group.items.map((item) =>
    (group.show ? (group.show(typeof item === 'string' ? item : menuKey(item), state) ? '1' : '0') : '1')).join('')).join('|'));
  // What each dropdown's own tools may show (a study's physics hides some): they decide which tools could be lifted.
  const inner = useApp((state) => ribbonFor({ workspace: state.workspace, designTab: shownTab(state), blender:state.doc.kind==='blender' }, sketching).map((group) => (group.show
    ? group.items.map((item) => (typeof item === 'string' ? '' : item.items.map((id) => (id === SEP || group.show!(id, state) ? '1' : '0')).join(''))).join(',') : '')).join('|'));
  const masks = items.split('|');
  const all = ribbonFor({ workspace, designTab, blender }, sketching);
  const groups = all.map((group, index) => ({ group, mask: masks[index] ?? '' })).filter(({ group, mask }, index) => visibility[index] === '1' && (!group.show || mask.includes('1')));
  const context = sketching ? 'sketch' : workspace === 'design' ? `design-${blender?'blender-':''}${designTab}` : workspace;

  // Desktop: fold whole groups (lowest priority first) until the rest fit. Widths come from the hidden footprints, never
  // from the drawn ribbon, so folding can't feed back into the measurement.
  const desktop = useDesktop();
  const ribbonRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [folded, setFolded] = useState<{ layout: string; titles: string[]; lifted: Record<string, number> }>({ layout: '', titles: [], lifted: {} });
  const layout = `${context}|${visibility}|${items}|${inner}|${used}`;
  const steps = groups.map(({ group, mask }) => groupSteps(group, mask, useApp.getState()));
  const titles = groups.map(({ group }) => group.title);
  const fit = useCallback((fresh: boolean) => {
    const ribbon = ribbonRef.current, measure = measureRef.current;
    if (!ribbon || !measure) return;
    const style = getComputedStyle(ribbon);
    const room = ribbon.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    // Widths come from the hidden footprints (each group nested, folded, and every tool a dropdown could give up).
    const measured: FitGroup[] = groups.map(({ group }, index) => {
      const row = measure.children[index];
      const width = (kind: 'expanded' | 'collapsed') => (row?.querySelector(`[data-footprint="${kind}"]`) as HTMLElement | null)?.getBoundingClientRect().width ?? 0;
      const menuWidth = (menu: string) => ((row?.querySelector(`[data-menu-footprint="${menu}"]`) as HTMLElement | null)?.getBoundingClientRect().width ?? 0) + 1;
      const buttons = Array.from(row?.querySelector('[data-footprint="steps"]')?.children ?? []).map((element) => element.getBoundingClientRect().width + 1);
      const total = new Map<string, number>(), seen = new Map<string, number>();
      for (const step of steps[index]) total.set(step.menu, (total.get(step.menu) ?? 0) + 1);
      // A tool's step is the button's width; the last tool of a dropdown also takes the dropdown's own button away.
      const deltas = steps[index].map((step, at) => {
        seen.set(step.menu, (seen.get(step.menu) ?? 0) + 1);
        return (buttons[at] ?? 0) - (seen.get(step.menu) === total.get(step.menu) ? menuWidth(step.menu) : 0);
      });
      return { compact: !!group.compact, priority: group.priority ?? 0, nested: width(group.compact ? 'collapsed' : 'expanded'), folded: width('collapsed'), steps: deltas };
    });
    setFolded((previous) => {
      const same = !fresh && previous.layout === layout;
      const before: FitResult | null = same ? { folded: titles.map((title) => previous.titles.includes(title)), lifted: titles.map((title) => previous.lifted[title] ?? 0) } : null;
      const result = fitWithHysteresis(measured, room, before);
      const next = { layout, titles: titles.filter((_, index) => result.folded[index] && !groups[index].group.compact),
        lifted: Object.fromEntries(titles.map((title, index) => [title, result.lifted[index]] as const).filter(([, count]) => count > 0)) };
      return same && JSON.stringify(next) === JSON.stringify(previous) ? previous : next;
    });
  }, [layout]); // titles, groups and steps follow from layout
  useLayoutEffect(() => {
    if (!desktop) return;
    fit(true);
    // Applied before the frame paints, so a resize never shows the ribbon overflowing.
    const observer = new ResizeObserver(() => flushSync(() => fit(false)));
    if (ribbonRef.current) observer.observe(ribbonRef.current);
    // Footprints change size when the font arrives.
    for (const child of Array.from(measureRef.current?.children ?? [])) observer.observe(child);
    return () => observer.disconnect();
  }, [desktop, fit]);
  const collapsed = (group: RibbonGroup) => desktop && (!!group.compact || (folded.layout === layout && folded.titles.includes(group.title)));
  // The tools each group has on the strip now; the Pinned / Recent slot leaves out any that are already buttons.
  const lifted = (index: number): Step[] => (desktop && folded.layout === layout && !collapsed(groups[index].group) ? steps[index].slice(0, folded.lifted[groups[index].group.title] ?? 0) : []);
  const visibleLifted = new Set(groups.flatMap((_, index) => lifted(index).map((step) => step.id)));

  // Whatever still doesn't fit (a narrow window, or every group folded) scrolls sideways: the hidden end fades, and a
  // mouse wheel scrolls it, so no command is ever out of reach.
  const [more, setMore] = useState('');
  const edges = useCallback(() => {
    const ribbon = ribbonRef.current;
    if (!ribbon) return;
    const start = ribbon.scrollLeft > 1, end = ribbon.scrollLeft + ribbon.clientWidth < ribbon.scrollWidth - 1;
    setMore(start && end ? 'both' : start ? 'start' : end ? 'end' : '');
  }, []);
  const edgesObserver = useRef<ResizeObserver | null>(null);
  useLayoutEffect(() => {
    const ribbon = ribbonRef.current;
    if (!ribbon) return;
    const observer = new ResizeObserver(edges);
    edgesObserver.current = observer;
    observer.observe(ribbon);
    ribbon.addEventListener('scroll', edges, { passive: true });
    return () => { observer.disconnect(); ribbon.removeEventListener('scroll', edges); };
  }, [edges]);
  useLayoutEffect(() => {
    // The groups' row is replaced when the context changes and grows when the font arrives.
    for (const row of Array.from(ribbonRef.current?.children ?? [])) if (row.classList.contains(styles.groups)) edgesObserver.current?.observe(row);
    edges();
  });
  const wheel = (event: WheelEvent<HTMLDivElement>) => {
    const ribbon = event.currentTarget;
    if (ribbon.scrollWidth <= ribbon.clientWidth + 1 || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    ribbon.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? ribbon.clientWidth : 1);
  };

  return (
    <div ref={ribbonRef} className={styles.ribbon} role="toolbar" aria-label="Commands" data-context={sketching ? 'sketch' : undefined}
      data-more={more || undefined} onWheel={wheel}
      data-folded={desktop ? groups.filter(({ group }) => collapsed(group)).map(({ group }) => group.title).join(',') : undefined}>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={context}
          className={styles.groups}
          exit={{ opacity: 0, y: -4, transition: { duration: 0.1 } }}
        >
          {groups.map(({ group, mask }, index) => <Group key={group.title} group={group} index={index} hidden={mask} collapsed={collapsed(group)} lift={lifted(index)} hide={visibleLifted} />)}
        </motion.div>
      </AnimatePresence>
      {desktop && (
        <div ref={measureRef} className={styles.measure} aria-hidden inert>
          {groups.map(({ group, mask }) => (
            <div key={group.title} className={styles.footprints}>
              <GroupFootprint group={group} hidden={mask} collapsed={false} steps={steps[groups.findIndex((entry) => entry.group === group)]} />
              <GroupFootprint group={group} hidden={mask} collapsed steps={[]} />
            </div>
          ))}
        </div>
      )}
      <div className={styles.accent} />
    </div>
  );
}
