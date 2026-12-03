"""Read compatibility only. Retired product identifiers never appear in the UI.

Profile folders are not migrated: the data folder is CADSI (vault.data_directory)
and no older Steve-named profile folder is read, copied or changed."""

ARCHIVE_FORMATS = ('steve.project', 'stevelocal.project')


def legacy_keyring_key(keyring):
    return keyring.get_password('SteveLocal', 'vault-encryption-key')
