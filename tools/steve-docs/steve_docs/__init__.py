"""STEVE /docs prototype: a documentation tree that lives beside a STEVE project.

Standalone. It reads STEVE's on-disk project format (project.steve, revisions/<id>/
document.json and geometry.json) and never writes into STEVE's own files. Export
uses STEVE's unmodified cad_archive format, with an extra docs/ folder.
"""
__version__ = '0.1.0'
