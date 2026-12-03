"""0030 (docs side): illumination-view names a viewer by reference; the page still carries its static table."""
import unittest

from helpers import TempProject, edit, node_path

from steve_docs import build as docs
from steve_docs.errors import DocsErrors

DATA = "id: illum\nvalues:\n  cases:\n    A: {lux: 300, uniformity: 0.8}\n"


def add_embed(t, view_line='view: illumination-v1\n'):
    (t.project / 'docs' / 'data' / 'illum.yaml').write_text(DATA)
    edit(node_path(t.project, 'study-hole-size'), 'caption: Candidate diameters\n```\n',
         'caption: Candidate diameters\n```\n\n```steve-embed\ntype: illumination-view\ndataset: illum\ncase: A\n' + view_line + '```\n')


class ViewEmbedTests(unittest.TestCase):
    def test_view_is_a_data_attribute_and_the_fallback_table_stays(self):
        with TempProject() as t:
            add_embed(t)
            docs.build(t.project, t.out)
            page = (t.out / 'study-hole-size.html').read_text()
        self.assertIn('data-view="illumination-v1"', page)
        self.assertIn('<table>', page.split('illumination-view')[1])
        self.assertNotIn('<script', page)          # the docs build never ships a script

    def test_a_bad_view_name_is_an_error(self):
        for bad in ('../x', 'Illum', 'a b', 'http://x'):
            with TempProject() as t:
                add_embed(t, f'view: {bad}\n')
                with self.assertRaises(DocsErrors, msg=bad):
                    docs.status(t.project)

    def test_view_is_optional(self):
        with TempProject() as t:
            add_embed(t, '')
            docs.build(t.project, t.out)
            self.assertNotIn('data-view', (t.out / 'study-hole-size.html').read_text())


if __name__ == '__main__':
    unittest.main()
