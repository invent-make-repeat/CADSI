"""Local document revisions and source packages using Studio's HTTP contracts."""
import copy
from fastapi import HTTPException
from steve_desktop import doc_author


def install(server):
    app = server.app

    @app.get('/v1/documents/{identifier}/classification')
    def classification(identifier: str):
        """{classification, pending, legacy}: the model's class, whether the person still has to choose, and whether it
        predates the gate (no class chosen yet, so confidential)."""
        with server.lock:
            return server.project_for(identifier).classification()

    @app.put('/v1/documents/{identifier}/classification')
    def set_classification(identifier: str, body: dict):
        """The person's choice from the class prompt. Only public, internal or confidential are accepted."""
        with server.lock:
            project = server.project_for(identifier)
            # Internal ↔ Public checks the live share address first (cad_share.class_change_problem).
            from steve_desktop.cad_share import class_change_problem
            problem = class_change_problem(server, identifier, project.classification(), body.get('classification'))
            if problem:
                raise HTTPException(409, problem)
            try:
                return project.set_classification(body.get('classification'))
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from None

    @app.put('/v1/documents/{identifier}/properties')
    def set_properties(identifier: str, body: dict):
        """The person's (or an invited Bot's) Part number and Description for this document, and a design's per-instance
        overrides ({"instance_properties": {"<instance>": {"part_number", "description"}}}, null removes one). A new
        revision with the same source: the history lists it, older revisions keep their values, and the preview stays.
        `revision` (optional) must be the one the caller read. A linked part or assembly placed in the design is read only there:
        overrides for it are refused (422); edit its origin document instead."""
        from steve_desktop import doc_properties
        from steve_desktop.cad_server import now

        def shown(doc):  # What the caller sees: a copy without the overrides stored for linked instances (they stay stored).
            out = copy.deepcopy(doc)
            kept, _ = doc_properties.own_instances(server.state['documents'], server.state.get('builds'), doc)
            if kept:
                out['instance_properties'] = kept
            else:
                out.pop('instance_properties', None)
            return out
        with server.lock:
            server.project_for(identifier)
            existing = server.state['documents'][identifier]
            if existing.get('deleted_at'):
                raise HTTPException(409, 'The document is in the Trash; restore it first.')
            if body.get('revision') is not None and body['revision'] != existing['revision']:
                raise HTTPException(409, 'Document changed. Reopen or reconcile your edits.')
            try:
                doc_properties.refuse_linked(server.state['documents'], server.state.get('builds'), existing, body)
                change = doc_properties.plan(existing, body)
                draft = copy.deepcopy(existing)
                changed = doc_properties.apply(draft, change)
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from None
            if not changed:
                return shown(existing)
            server.state.setdefault('history', {}).setdefault(identifier, []).append(copy.deepcopy(existing))
            existing.clear()
            existing.update(draft, message=doc_properties.message(changed), revision=draft['revision'] + 1, updated_at=now())
            doc_author.stamp(existing)
            server.save()
            return shown(existing)

    def material_reply(identifier):
        from steve_desktop import doc_material, doc_properties
        doc = server.state['documents'][identifier]
        rows = doc_properties.linked_instances(server.state['documents'], server.state.get('builds'), doc)
        return doc, rows, doc_material, doc_properties

    @app.get('/v1/documents/{identifier}/material')
    def get_material(identifier: str):
        """The document's material (a Part: its `model.material`), its own components' (a Design) and each linked instance's origin material
        (read only there), read from the source. Nothing is built or changed."""
        with server.lock:
            server.project_for(identifier)
            doc, rows, doc_material, _ = material_reply(identifier)
            return {'document_id': identifier, 'revision': doc['revision'], **doc_material.view(server.state['documents'], server.state.get('builds'), doc, rows, server.revision)}

    @app.post('/v1/documents/{identifier}/material/edit')
    def edit_material(identifier: str, body: dict):
        """What setting materials would write: {"material": id|null} for a Part, {"components": {"<own component id>": id|null}} for a Design. Returns the
        edited source (`code`, `files`) and `changes`; nothing is saved (the caller saves the revision, with its build check). A linked part or assembly is
        refused (422 "linked_instance: ..."): its material is its origin's. `revision` (optional) must be the one the caller read."""
        with server.lock:
            server.project_for(identifier)
            doc, rows, doc_material, doc_properties = material_reply(identifier)
            if doc.get('deleted_at'):
                raise HTTPException(409, 'The document is in the Trash; restore it first.')
            if body.get('revision') is not None and body['revision'] != doc['revision']:
                raise HTTPException(409, 'Document changed. Reopen or reconcile your edits.')
            try:
                planned = doc_material.plan(server.state['documents'], server.state.get('builds'), server.state.get('materials', {}), doc, body, doc_properties.is_linked, rows)
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from None
            return {'document_id': identifier, 'revision': doc['revision'], 'message': doc_material.message(planned['changes']) if planned['changed'] else None, **planned}

    @app.get('/v1/documents/{identifier}/package')
    def package(identifier: str, revision: int | None = None):
        documents, seen = [], set()

        def visit(doc):
            key = (doc['id'], doc['revision'])
            if key in seen:
                return
            seen.add(key)
            documents.append({**doc, 'document_id': doc['id']})
            for ref in doc.get('links', {}).values():
                visit(server.revision(ref['document_id'], ref['revision']))
        with server.lock:
            visit(server.revision(identifier, revision))
        return {'documents': documents}

    @app.get('/v1/documents/{identifier}/history')
    def history(identifier: str):
        with server.lock:
            documents = [*server.state.get('history', {}).get(identifier, []), server.revision(identifier)]
            return {'document_id': identifier, 'revisions': [
                {'event_id': d['revision'], 'revision': d['revision'], 'recorded_at': d['updated_at'], 'commit_id': str(d['revision']),
                 'message': d.get('message'), 'preview_build_id': server.matching_preview(d, d.get('preview_build_id')),
                 **({'by': doc_author.public(d.get('author'))} if doc_author.public(d.get('author')) else {})}
                for d in reversed(documents)]}

    @app.get('/v1/documents/{identifier}/history/{commit}')
    def historical(identifier: str, commit: int):
        return {'commit_id': str(commit), 'document': server.revision(identifier, commit)}

    def restore_to(identifier, previous, revision, message):
        """Writes `previous` as a new revision on top of `revision` (the current one), through the normal save path
        (update_document: the same checks, the author of this request, and nothing deleted). Caller holds the lock."""
        previous['revision'] = revision
        previous['message'] = message
        doc = server.update_document(identifier, previous)
        from steve_desktop import doc_properties  # The restored revision's Part number and Description come back with it.
        for key in (*doc_properties.FIELDS, 'instance_properties'):
            if previous.get(key):
                doc[key] = previous[key]
            else:
                doc.pop(key, None)
        server.save()
        build = server.state['builds'].get(doc.get('preview_build_id'))
        if build is None:
            build = server.submit(doc)
        return doc, build

    @app.post('/v1/documents/{identifier}/history/restore')
    def restore(identifier: str, body: dict):
        if body.get('branch', 'main') != 'main':
            raise HTTPException(422, 'This local document has only a main revision history.')
        with server.lock:
            previous = server.revision(identifier, int(body['commit_id']))
            doc, build = restore_to(identifier, previous, body['revision'], f"Restored revision {body['commit_id']}")
            return {'document': doc, 'model': build, 'restored_from': body['commit_id']}

    @app.post('/v1/documents/{identifier}/history/undo')
    def undo(identifier: str, body: dict):
        """Undo a Bot's change: {commit_id: the Bot's revision, revision: the current one, later?: N}. Non-destructive:
        a new revision restores the version just before the Bot's, attributed to whoever asked; every revision stays in
        history. When N later revisions sit on top of the Bot's, `later` must say N (the person confirmed rolling them
        back too), or 409 later_changes. Only a person may undo (a Bot can't undo itself or another Bot here); who may
        edit, and Review mode, are checked by the hosted Worker before this is reached."""
        who = doc_author.current()
        if who and who['kind'] != 'person':
            raise HTTPException(403, 'Only a person can undo a Bot change.')
        with server.lock:
            server.project_for(identifier)
            existing = server.state['documents'][identifier]
            if existing.get('deleted_at'):
                raise HTTPException(409, 'The document is in the Trash; restore it first.')
            try:
                target = int(body.get('commit_id'))
                current = int(body.get('revision'))
            except (TypeError, ValueError):
                raise HTTPException(422, 'Send the Bot revision (commit_id) and the current revision.') from None
            if current != existing['revision']:
                raise HTTPException(409, 'Document changed. Reopen or reconcile your edits.')
            try:
                change = server.revision(identifier, target)
            except ValueError:
                raise HTTPException(404, 'That revision is not in this document\'s history.') from None
            author = doc_author.public(change.get('author'))
            if not author or not author['bot']:
                raise HTTPException(422, 'Only a change a Bot made can be undone this way. Use Restore for other versions.')
            if target <= 1:
                raise HTTPException(422, 'The Bot created this document; there is no earlier version to go back to.')
            later = existing['revision'] - target
            if later > 0 and body.get('later') != later:
                raise HTTPException(409, {'code': 'later_changes', 'later': later,
                                          'message': f"This also rolls back {later} later change{'s' if later != 1 else ''}. Confirm to undo."})
            before = server.revision(identifier, target - 1)
            doc, build = restore_to(identifier, before, existing['revision'], f"Undid {author['name']}'s change (revision {target})")
            return {'document': doc, 'model': build, 'undone': target, 'restored_from': target - 1, 'rolled_back': later}

    def references(identifier):
        designs = [{'id': d['id'], 'name': d['name'], 'trashed': bool(d.get('deleted_at')), 'branches': []}
                   for d in server.state['documents'].values()
                   if any(ref.get('document_id') == identifier for ref in d.get('links', {}).values())]
        return {'designs': designs, 'studies': [], 'programs': [], 'count': len(designs),
                'used_by': f'Used by {len(designs)} designs' if designs else ''}

    @app.get('/v1/documents/{identifier}/references')
    def read_references(identifier: str):
        return references(identifier)

    @app.post('/v1/trash')
    def trash(body: dict):
        from steve_desktop.cad_server import now
        moved, skipped = [], []
        with server.lock:
            for identifier in body.get('ids', []):
                doc = server.state['documents'].get(identifier)
                if not doc or doc.get('deleted_at'):
                    skipped.append({'id': identifier, 'reason': 'Document not found or already in Trash.'})
                    continue
                doc.update(deleted_at=now(), deleted_by='Local')
                moved.append({'document': copy.deepcopy(doc), 'used_by': references(identifier)['used_by']})
            server.save()
        return {'moved': moved, 'skipped': skipped}

    @app.get('/v1/trash')
    def list_trash():
        return {'retention_days': None, 'documents': [
            {**d, 'purge_at': None, 'references': references(d['id']), 'used_by': references(d['id'])['used_by']}
            for d in server.state['documents'].values() if d.get('deleted_at')]}

    @app.post('/v1/trash/restore')
    def untrash(body: dict):
        restored, skipped = [], []
        with server.lock:
            for identifier in body.get('ids', []):
                doc = server.state['documents'].get(identifier)
                if not doc or not doc.get('deleted_at'):
                    skipped.append({'id': identifier, 'reason': 'Document is not in Trash.'})
                    continue
                doc.pop('deleted_at', None)
                doc.pop('deleted_by', None)
                restored.append(copy.deepcopy(doc))
            server.save()
        return {'restored': restored, 'skipped': skipped}
