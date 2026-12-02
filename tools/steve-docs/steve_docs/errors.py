"""One error type with a location, so a broken doc reads like a compiler error."""


class DocsError(ValueError):
    def __init__(self, message, path=None, line=None):
        self.message = message
        self.path = path
        self.line = line
        where = ''
        if path:
            where = f'{path}:{line}: ' if line else f'{path}: '
        super().__init__(where + message)


class DocsErrors(ValueError):
    """Several errors found in one pass; the build reports all of them, then stops."""

    def __init__(self, errors):
        self.errors = list(errors)
        super().__init__(f'{len(self.errors)} docs error(s):\n' + '\n'.join('  ' + str(e) for e in self.errors))
