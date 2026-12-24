"""Temporary-host acceptance for the recovery toggle, permissions and original attachment restore."""
import base64
import json
import io
import zipfile
import os
import sqlite3
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

base = os.environ["ORBIT_E2E_BASE_URL"]
db_path = Path(os.environ["ORBIT_DB_PATH"])
media = Path(os.environ["ORBIT_MEDIA_DIR"])
assert base.startswith("http://127.0.0.1:") and db_path.is_relative_to("/tmp") and media.is_relative_to("/tmp")
s = json.loads(Path(os.environ["ORBIT_QA_STATE_FILE"]).read_text())
payload = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==")
asset_key = "recovery-qa/original.png"
with sqlite3.connect(db_path) as db:
    record = db.execute(
        "INSERT INTO cross_records(project_id,kind,title,creator_id,maker_id,status,version_number) VALUES(?,'mother','员工补传验收',?,?,'approved',1) RETURNING id",
        (s["project"], s["worker"], s["worker"]),
    ).fetchone()[0]
    def seed_file(record_id, key, uploader):
        return db.execute(
            "INSERT INTO cross_files(record_id,storage_path,file_name,mime_type,file_size,uploader_id) VALUES(?,?,'original.png','image/png',?,?) RETURNING id",
            (record_id, key, len(payload), uploader),
        ).fetchone()[0]
    file_id = seed_file(record, asset_key, s["worker"])
    private_record = db.execute(
        "INSERT INTO cross_records(project_id,kind,title,creator_id,maker_id,status) VALUES(?,'mother','不可见资料',?,?,'approved') RETURNING id",
        (s["project"], s["admin"], s["admin"]),
    ).fetchone()[0]
    private_file = seed_file(private_record, "recovery-qa/private.png", s["admin"])
    before = db.execute("SELECT status,revision,version_number FROM cross_records WHERE id=?", (record,)).fetchone()

endpoint = "/api/admin/media-recovery"
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/chromium", args=["--no-sandbox"])
    ctx = browser.new_context(base_url=base)
    name, token = s["cookies"]["worker"].split("=", 1)
    ctx.add_cookies([{"name": name, "value": token, "url": base}])
    worker = ctx.request
    admin = p.request.new_context(base_url=base, extra_http_headers={"cookie": s["cookies"]["admin"]})
    assert worker.get(endpoint).json()["enabled"] is False
    assert worker.patch(endpoint, data={"enabled": True}).status == 403
    assert worker.put(endpoint + f"?id={file_id}", data=payload).status == 403
    assert admin.patch(endpoint, data={"enabled": True}).ok
    for kind in admin.get(endpoint).json()["kinds"]:
        result = admin.get(endpoint + "?kind=" + kind["key"])
        assert result.ok, (kind, result.text())
    assert worker.get(endpoint + f"?record={private_record}").json()["rows"] == []
    assert worker.put(endpoint + f"?id={private_file}", data=payload).status == 404
    wrong_size = worker.put(endpoint + f"?id={file_id}", data=payload[:-1])
    assert wrong_size.status == 409 and not (media / asset_key).exists()

    page = ctx.new_page()
    page.goto("/")
    page.get_by_role("button", name="临时附件补传", exact=True).click()
    page.get_by_role("textbox", name="搜索").fill("员工补传验收")
    page.get_by_role("button", name="搜索", exact=True).click()
    page.get_by_label("补传 original.png", exact=True).set_input_files(
        {"name": "employee-copy.png", "mimeType": "image/png", "buffer": payload}
    )
    page.get_by_role("dialog", name="操作确认", exact=True).get_by_role("button", name="确认继续").click()
    expect(page.get_by_role("status")).to_contain_text("已补回")
    assert (media / asset_key).read_bytes() == payload
    assert worker.put(endpoint + f"?id={file_id}", data=payload).status == 409

    served = worker.get(f"/api/cross-records/files/{file_id}?projectId={s['project']}")
    assert served.status == 200 and served.body() == payload
    with sqlite3.connect(db_path) as db:
        assert db.execute("SELECT status,revision,version_number FROM cross_records WHERE id=?", (record,)).fetchone() == before

    page.locator(f"#project-tab-{s['project']}").click()
    page.get_by_role("dialog", name="操作确认", exact=True).get_by_role("button", name="确认继续").click()
    page.get_by_role("navigation", name="项目二级导航").get_by_role("button", name="母版库").click()
    page.get_by_role("tab", name="已通过").click()
    page.locator(f'tr[data-record-id="{record}"]').get_by_text("员工补传验收", exact=True).click()
    page.get_by_role("button", name="修改文件", exact=True).click()
    files = page.get_by_role("dialog", name="修改文件", exact=True)
    files.get_by_label("替换文件 original.png", exact=True).set_input_files(
        {"name": "replacement.png", "mimeType": "image/png", "buffer": payload}
    )
    page.get_by_role("dialog", name="操作确认", exact=True).get_by_role("button", name="确认继续").click()
    expect(files.get_by_text("replacement.png", exact=True)).to_be_visible()
    files.get_by_role("button", name="改名", exact=True).click()
    files.get_by_role("textbox", name="新文件名", exact=True).fill("renamed.png")
    files.get_by_role("button", name="保存名称", exact=True).click()
    expect(files.get_by_text("renamed.png", exact=True)).to_be_visible()
    expect(files.get_by_label("上传新附件", exact=True)).to_be_enabled()
    files.get_by_label("上传新附件", exact=True).set_input_files({"name":"extra.png","mimeType":"image/png","buffer":payload})
    expect(files.get_by_text("extra.png", exact=True)).to_be_visible()
    files.get_by_role("row").filter(has_text="extra.png").get_by_role("button", name="删除", exact=True).click()
    page.get_by_role("dialog", name="请确认操作", exact=True).get_by_role("button", name="确认继续").click()
    expect(files.get_by_text("extra.png", exact=True)).to_have_count(0)
    assert (media / asset_key).read_bytes() == payload
    batch = files.get_by_label("批量上传并整组替换", exact=True)
    expect(batch).to_be_enabled()
    batch.set_input_files([
        {"name":"valid.png","mimeType":"image/png","buffer":payload},
        {"name":"invalid.png","mimeType":"image/png","buffer":b"bad image"},
    ])
    page.get_by_role("dialog", name="操作确认", exact=True).get_by_role("button", name="确认继续").click()
    expect(files.get_by_role("alert")).to_contain_text("invalid.png")
    expect(files.get_by_text("renamed.png", exact=True)).to_be_visible()
    expect(files.get_by_text("valid.png", exact=True)).to_have_count(0)
    expect(batch).to_be_enabled()
    batch.set_input_files([
        {"name":f"batch-{i}.png","mimeType":"image/png","buffer":payload}
        for i in range(10)
    ])
    page.get_by_role("dialog", name="操作确认", exact=True).get_by_role("button", name="确认继续").click()
    expect(files.get_by_role("status")).to_contain_text("整组替换成功")
    expect(files.get_by_text("renamed.png", exact=True)).to_have_count(0)
    expect(files.locator("tbody tr")).to_have_count(10)
    with sqlite3.connect(db_path) as db:
        current_files = db.execute("SELECT id,file_name FROM cross_files WHERE record_id=? AND active=1 ORDER BY position", (record,)).fetchall()
        assert [r[1] for r in current_files] == [f"batch-{i}.png" for i in range(10)]
        assert db.execute("SELECT cover_file_id FROM cross_records WHERE id=?", (record,)).fetchone()[0] == current_files[0][0]
        assert db.execute("SELECT active FROM cross_files WHERE id=?", (file_id,)).fetchone() == (0,)
    # The approved ring package was recovered after its original disk failed.
    with sqlite3.connect(db_path) as db:
        original = seed_file(s["main"], "recovery-qa/missing-ring.png", s["admin"])
        document = seed_file(s["child"], "recovery-qa/ring.pdf", s["admin"])
        db.execute("UPDATE cross_files SET file_name='ring.pdf',mime_type='application/pdf' WHERE id=?", (document,))
        db.execute("UPDATE cross_records SET status='approved',version_number=1 WHERE id=?", (s["child"],))
        original_snapshot = json.dumps({"files":[{"id":original}],"data":{"productTitle":"Ring"}})
        for detail_id,snapshot in [(s["main"],original_snapshot),(s["child"],json.dumps({"files":[{"id":document}],"data":{}}))]:
            db.execute("INSERT INTO cross_versions(record_id,version_number,snapshot_json,submitter_id) VALUES(?,1,?,?)", (detail_id,snapshot,s["admin"]))
        main_revision = db.execute("SELECT revision FROM cross_records WHERE id=?", (s["main"],)).fetchone()[0]
    pdf = media / "recovery-qa/ring.pdf"
    pdf.write_bytes(b"%PDF-1.4\nring document")
    delivery = f"/api/cross-records/{s['main']}/delivery?projectId={s['project']}"
    missing = admin.post(delivery,data={"group":True})
    assert missing.status == 409 and "original.png" in missing.json()["error"],missing.text()
    replace = admin.post(
        f"/api/cross-records/{s['main']}/recovery-files?projectId={s['project']}&action=replace_group&revision={main_revision}",
        multipart={"files":{"name":"ring-recovered.png","mimeType":"image/png","buffer":payload}},
    )
    assert replace.ok,replace.text()
    pdf.unlink()
    missing_doc = admin.post(delivery,data={"group":True})
    assert missing_doc.status == 409 and "ring.pdf" in missing_doc.json()["error"],missing_doc.text()
    pdf.write_bytes(b"%PDF-1.4\nring document")
    assert admin.patch(endpoint, data={"enabled": False}).ok
    # Restored package remains downloadable after turning the recovery switch off.
    prepared = admin.post(delivery,data={"group":True})
    assert prepared.ok,prepared.text()
    response = admin.get(prepared.json()["url"])
    assert response.ok,response.text()
    with zipfile.ZipFile(io.BytesIO(response.body())) as archive:
        assert archive.testzip() is None
        assert archive.read(f"{s['main']}-V1/01.png") == payload
        assert archive.read(f"{s['child']}-V1/01.pdf") == pdf.read_bytes()
    with sqlite3.connect(db_path) as db:
        assert db.execute("SELECT snapshot_json FROM cross_versions WHERE record_id=? AND version_number=1",(s["main"],)).fetchone() == (original_snapshot,)

    blocked=worker.post(f"/api/cross-records/{record}/recovery-files?projectId={s['project']}&action=remove&revision={before[1]+5}&fileId={file_id}")
    assert blocked.status==403

    assert worker.put(endpoint + f"?id={file_id}", data=payload).status == 403
    page.reload()
    expect(page.get_by_role("button", name="临时附件补传", exact=True)).to_have_count(0)
    browser.close()

with sqlite3.connect(db_path) as db:
    assert db.execute("SELECT status,revision,version_number FROM cross_records WHERE id=?", (record,)).fetchone() == (before[0],before[1]+5,before[2])
    restored = db.execute("SELECT user_id FROM audit_logs WHERE action='media.restore_missing' AND object_id=?", (f"cross:{file_id}",)).fetchone()
    assert restored == (s["worker"],)
print("PASS: default closed, admin toggle, employee restore, hidden record protection, size mismatch, no overwrite, original preview, direct record replacement/rename/add/delete, atomic ten-image replacement, recovered ring ZIP, unchanged approval and version")
