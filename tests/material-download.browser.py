"""Exercise material downloads against a fresh, isolated host using Chromium."""
import io, os, sqlite3, zipfile
from pathlib import Path
from playwright.sync_api import sync_playwright

base = os.environ["ORBIT_E2E_BASE_URL"]
db_path = Path(os.environ["ORBIT_DB_PATH"])
media = Path(os.environ["ORBIT_MEDIA_DIR"])
assert base.startswith("http://127.0.0.1:") and db_path.is_relative_to("/tmp") and media.is_relative_to("/tmp")
password = "Material-QA-2026!"
payload = b"isolated material download fixture"
with sync_playwright() as p, sqlite3.connect(db_path) as db:
    browser = p.chromium.launch(executable_path="/usr/bin/chromium", args=["--no-sandbox"])
    ctx = browser.new_context(base_url=base, accept_downloads=True, viewport={"width":1440,"height":1000})
    api = ctx.request
    assert api.get("/api/setup").json()["setupRequired"]
    setup = api.post("/api/setup", data={"username":"hjt","displayName":"测试主账号","password":password})
    assert setup.status == 201, setup.text()
    project = api.get("/api/projects").json()["projects"][0]["id"]
    response = api.post("/api/projects", data={"name":"素材下载隔离项目"})
    assert response.status == 201, response.text()
    other_project = response.json()["id"]
    user = db.execute("SELECT id FROM users WHERE username='hjt'").fetchone()[0]
    def seed(code, title):
        material = db.execute("INSERT INTO material_sets(code,title,account_id,uploader_user_id,status) VALUES(?,?,?,?,'admitted') RETURNING id", (code,title,project,user)).fetchone()[0]
        file = db.execute("INSERT INTO material_files(set_id,position,file_name,storage_path,mime_type,file_size,upload_status) VALUES(?,1,'fixture.mp4',?,'video/mp4',?,'complete') RETURNING id", (material,code,len(payload))).fetchone()[0]
        (media / code).write_bytes(payload)
        return material, file
    first, file = seed("QA-MAT-A", "下载验收素材甲")
    second, _ = seed("QA-MAT-B", "下载验收素材乙")
    db.commit()

    file_path = f"/api/material-files/{file}/file"
    set_path = f"/api/material-sets/{first}/download"
    assert api.get(set_path).status == 409
    assert api.get(f"{file_path}?projectId={project}").body() == payload
    single = api.get(f"{file_path}?projectId={project}&download=1")
    assert single.status == 400 and "整套" in single.json()["error"]
    assert api.get(f"{file_path}?projectId={other_project}").status == 403
    assert api.get(f"{set_path}?projectId={other_project}").status == 403
    anonymous = p.request.new_context(base_url=base)
    assert anonymous.get(f"{set_path}?projectId={project}").status == 401

    page = ctx.new_page()
    page.set_default_timeout(12000)
    errors = []
    sync_requests = []
    page.on("request", lambda request: sync_requests.append(request.url) if any(path in request.url for path in ("/employee-api/", "/api/employee-sync", "/api/admin/sync-control", "/api/offline-uploads", "/api/sync-state")) else None)
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("dialog", lambda dialog: dialog.accept())
    page.goto("/")
    page.get_by_role("heading", name="选择项目开始工作").wait_for()
    tab = page.locator(f"#project-tab-{project}")
    tab.click()
    page.get_by_role("button", name="确认继续").click()
    page.get_by_role("button", name="素材中心").click()
    page.get_by_text("下载验收素材甲", exact=True).click()
    link = page.get_by_role("link", name="下载整套 ZIP")
    assert link.get_attribute("href") == f"{set_path}?projectId={project}"
    with page.expect_download() as event:
        link.click()
    def check_zip(zip_file):
        with zipfile.ZipFile(zip_file) as z:
            assert z.namelist() == ["001-fixture.mp4"]
            assert z.read(z.namelist()[0]) == payload
    check_zip(event.value.path())
    page.get_by_role("dialog", name="下载验收素材甲").get_by_role("button", name="关闭弹窗").click()

    endpoint = "/api/business-batch"
    items = [{"key":first}, {"key":second}]
    page.get_by_role("checkbox", name="选择下载验收素材甲").check()
    page.get_by_role("checkbox", name="选择下载验收素材乙").check()
    page.get_by_role("region", name="批量操作").get_by_role("button", name="下载", exact=True).click()
    page.get_by_role("button", name="检查所选资料").click()
    page.get_by_text("可处理 2 条", exact=True).wait_for()
    with page.expect_download() as event, page.expect_response(
        lambda response: response.url.endswith(endpoint)
        and (response.request.post_data_json or {}).get("mode") == "download"
    ) as ticket:
        page.get_by_role("button", name="确认处理符合条件的资料").click()
    url = ticket.value.json()["url"]
    request_data = {"kind":"material", "action":"download", "mode":"download", "confirmed":True, "items":items}
    with zipfile.ZipFile(event.value.path()) as archive:
        assert len(archive.namelist()) == 2
        for name in archive.namelist():
            check_zip(io.BytesIO(archive.read(name)))
    assert api.get(url).status == 403
    wrong_batch = api.post(endpoint, headers={"x-orbit-project-id":str(other_project)}, data=request_data)
    assert wrong_batch.status == 409, wrong_batch.text()
    assert db.execute("SELECT COUNT(*) FROM material_downloads").fetchone()[0] == 3
    assert not errors, errors
    assert not sync_requests, sync_requests
    print("PASS: native whole-set download, single-file preview and download policy, two-set batch ZIP, ticket replay, login, project isolation, download records")
