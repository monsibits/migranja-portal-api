#!/usr/bin/env python3
# Local-only migration rehearsal. Uses a saved schema export and synthetic rows.
import json, sqlite3, tempfile, time, hashlib, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LIVE_ID = "43708e46-0ba5-49da-b91c-4da2b41ee1a0"

def tables(db):
    return [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]

def q(n):
    return '"' + n.replace('"', '""') + '"'

def snapshot(db, columns=None):
    out = {}
    names = list(columns) if columns is not None else tables(db)
    for t in names:
        cols = columns[t] if columns is not None else [r[1] for r in db.execute(f"PRAGMA table_info({q(t)})")]
        rows = db.execute(f"SELECT {','.join(map(q, cols))} FROM {q(t)}").fetchall()
        out[t] = {"columns": cols, "count": len(rows), "rows": sorted([list(r) for r in rows], key=repr)}
    return out

def checks(db):
    fk = db.execute("PRAGMA foreign_key_check").fetchall()
    integrity = db.execute("PRAGMA integrity_check").fetchall()
    assert not fk, fk
    assert integrity == [("ok",)], integrity

def insert(db, table, data):
    db.execute(f"INSERT INTO {q(table)} ({','.join(map(q,data))}) VALUES ({','.join('?' for _ in data)})", list(data.values()))

def apply(db, path):
    db.execute("BEGIN")
    try:
        # sqlite3.executescript commits first; execute complete statements to keep one transaction.
        buf = ""
        for line in path.read_text().splitlines(keepends=True):
            buf += line
            if sqlite3.complete_statement(buf):
                db.execute(buf)
                buf = ""
        if buf.strip() and any(l.strip() and not l.strip().startswith("--") for l in buf.splitlines()):
            raise RuntimeError(f"Incomplete SQL in {path.name}")
        db.execute("INSERT INTO d1_migrations(name) VALUES (?)", (path.name,))
        db.commit()
    except Exception:
        db.rollback()
        raise

def main():
    export = json.loads(Path(sys.argv[1] if len(sys.argv)>1 else ROOT/"scripts/release/live-schema-20261231.json").read_text())
    result = {"source": "read-only live schema export", "exported_at": export["at"], "source_database": LIVE_ID,
              "target": "local temporary SQLite", "data": "synthetic", "initial_migrations": export["migrations"], "steps": []}
    with tempfile.TemporaryDirectory(prefix="migranja-migration-") as tmp:
        db = sqlite3.connect(Path(tmp)/"scratch.sqlite", isolation_level=None)
        db.execute("PRAGMA foreign_keys=ON")
        for obj in export["schema"]:
            db.execute(obj["sql"])
        for m in export["migrations"]:
            insert(db, "d1_migrations", m)
        now = "2026-12-31T00:00:00.000Z"
        for i in [0, 1]:
            tag = "sample" if i else "real"
            insert(db,"quotes",dict(id=f"q-{tag}",number=f"Q-{i}",client_name=f"Rehearsal {tag}",items="[]",status="accepted",total=12000,created_at=now,is_sample=i))
            insert(db,"events",dict(id=f"e-{tag}",date=f"2027-02-0{i+1}",client=f"Rehearsal {tag}",title=f"Rehearsal {tag}",status="Draft",created_at=now,is_sample=i,quote_id=f"q-{tag}"))
            insert(db,"contracts",dict(id=f"c-{tag}",number=f"C-{i}",quote_id=f"q-{tag}",event_id=f"e-{tag}",client_name=f"Rehearsal {tag}",total=12000,deposit_due=4000,terms="Rehearsal terms",status="draft",created_at=now,is_sample=i))
            insert(db,"payments",dict(id=f"p-{tag}",receipt_no=f"R-{i}",event_id=f"e-{tag}",quote_id=f"q-{tag}",contract_id=f"c-{tag}",client_name=f"Rehearsal {tag}",kind="downpayment",amount=4000,method="cash",received_at="2026-12-31",created_at=now,is_sample=i))
        checks(db)
        before = snapshot(db)
        result["initial_tables"] = len(before)
        applied = {m["name"] for m in export["migrations"]}
        migrations = [p for p in sorted((ROOT/"migrations").glob("*.sql")) if "0006" <= p.name[:4] <= "0015" and p.name not in applied]
        assert len(migrations) == 10
        versions_before_11 = None
        for p in migrations:
            assert Path(db.execute("PRAGMA database_list").fetchone()[2]).parent == Path(tmp)
            if p.name.startswith("0011"):
                for i, tag in [(0, "real"), (1, "sample")]:
                    insert(db, "contract_versions", dict(contract_id=f"c-{tag}", version=1, is_sample=i, created_at=now))
                versions_before_11 = snapshot(db, {"contract_versions": ["contract_id","version","is_sample","created_at","created_by","test_run"]})["contract_versions"]
            start = time.perf_counter()
            apply(db,p)
            checks(db)
            result["steps"].append({"migration":p.name,"status":"passed","ms":round((time.perf_counter()-start)*1000,2),
                                    "sha256":hashlib.sha256(p.read_bytes()).hexdigest(),"tables":len(tables(db)),"foreign_key_issues":0})
            if p.name.startswith("0011"):
                after11 = snapshot(db, {"contract_versions": versions_before_11["columns"]})["contract_versions"]
                assert after11["rows"] == versions_before_11["rows"], "0011 changed copied contract versions"
                copied = db.execute("SELECT contract_id, content_json FROM contract_versions").fetchall()
                assert len(copied) == 2 and all(json.loads(c)["terms"] == "Rehearsal terms" for _, c in copied)
                result["migration_0011_versions_preserved"] = after11["count"]

        columns = {t: before[t]["columns"] for t in before if t != "d1_migrations"}
        after = snapshot(db, columns)
        differences = [t for t in columns if before[t]["rows"] != after[t]["rows"]]
        result["existing_data_differences"] = differences
        # Existing legitimate data should survive unchanged.
        assert not differences, {t: {"before":before[t]["rows"],"after":after[t]["rows"]} for t in differences}
        result["existing_counts"] = {t: before[t]["count"] for t in columns if before[t]["count"]}
        result["final_tables"] = len(tables(db))
        result["final_migrations"] = [r[0] for r in db.execute("SELECT name FROM d1_migrations ORDER BY id")]

        fresh = sqlite3.connect(":memory:")
        for p in sorted((ROOT/"migrations").glob("*.sql")):
            fresh.executescript(p.read_text())
        def norm(conn):
            return {(r[0],r[1]): re.sub(r"\s+"," ",r[2] or "").strip().lower().replace(" if not exists","")
                    for r in conn.execute("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND tbl_name!='d1_migrations'")}
        a,b=norm(db),norm(fresh)
        result["schema_compared_with_fresh"] = {
            "only_rehearsed": sorted(f"{k[0]}:{k[1]}" for k in a.keys()-b.keys()),
            "only_fresh": sorted(f"{k[0]}:{k[1]}" for k in b.keys()-a.keys()),
            "different_sql": sorted(f"{k[0]}:{k[1]}" for k in a.keys()&b.keys() if a[k]!=b[k])}
        structural = []
        for t in sorted(set(tables(db)) | set(tables(fresh))):
            def structure(conn):
                cols = sorted((r[1], r[2].upper(), r[3], r[4], r[5]) for r in conn.execute(f"PRAGMA table_info({q(t)})"))
                fks = sorted((r[2], r[3], r[4], r[5], r[6]) for r in conn.execute(f"PRAGMA foreign_key_list({q(t)})"))
                return cols, fks
            if structure(db) != structure(fresh):
                structural.append(t)
        result["schema_compared_with_fresh"]["different_columns_or_foreign_keys"] = structural
        fresh.close()

        # Simulate a migration failing midway and verify transaction rollback.
        pre = snapshot(db)
        bad = Path(tmp)/"0099_simulated_failure.sql"
        bad.write_text("CREATE TABLE simulated_partial(id TEXT);\nDELETE FROM payments;\nINSERT INTO missing_table VALUES (1);\n")
        try:
            apply(db,bad)
            raise AssertionError("Simulated failure did not fail")
        except sqlite3.OperationalError as e:
            result["simulated_failure"] = str(e)
        assert snapshot(db) == pre
        assert not db.execute("SELECT 1 FROM sqlite_master WHERE name='simulated_partial'").fetchone()
        result["simulated_failure_rolled_back"] = True
        checks(db)
        result["integrity"] = "ok"
        result["foreign_key_issues"] = 0
        db.close()
    result["scratch_deleted"] = not Path(tmp).exists()
    print(json.dumps(result, indent=2))

if __name__ == "__main__":
    main()
