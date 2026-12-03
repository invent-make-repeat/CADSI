"""CADSI /docs prototype: a documentation tree that lives beside a CADSI project.

Standalone. It reads CADSI's on-disk project format (project.steve, revisions/<id>/
document.json and geometry.json) and never writes into CADSI's own files. Export
uses CADSI's unmodified cad_archive format, with an extra docs/ folder.
"""
__version__ = '0.1.0'
