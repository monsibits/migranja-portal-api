#!/usr/bin/env python3
# Local restore test with synthetic business data and files. No Cloudflare writes.
import base64, hashlib, json, os, sqlite3, tempfile, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import runpy
_helpers = runpy.run_path(str(Path(__file__).resolve().parent / "rehearse-migrations.py"))
ROOT = _helpers["ROOT"]
tables, q, snapshot, checks, insert, apply = (_helpers[n] for n in ["tables", "q", "snapshot", "checks", "insert", "apply"])

def main():
    export = json.loads((ROOT / "scripts/release/live-schema-20261231.json").read_text())
    with tempfile.TemporaryDirectory(prefix="migranja-restore-") as tmp:
        tmp = Path(tmp)
        os.chmod(tmp, 0o700)
        source = tmp / "source.sqlite"
        backup = tmp / "backup.sql"
        restored = tmp / "restored-scratch.sqlite"
        db = sqlite3.connect(source, isolation_level=None)
        db.execute("PRAGMA foreign_keys=ON")
        for obj in export["schema"]:
            db.execute(obj["sql"])
        for m in export["migrations"]:
            insert(db, "d1_migrations", m)
        for p in sorted((ROOT / "migrations").glob("*.sql")):
            if "0006" <= p.name[:4] <= "0014":
                apply(db, p)

        now = "2026-12-31T00:00:00.000Z"
        # Populate every table possible with one synthetic row per sample/real variant,
        # retrying tables whose foreign keys require parent rows.
        skipped = {}
        pending = [t for t in tables(db) if t != "d1_migrations"]
        for _ in range(4):
            remaining = []
            for t in pending:
                cols = db.execute(f"PRAGMA table_info({q(t)})").fetchall()
                fks = {r[3]: (r[2], r[4] or "id") for r in db.execute(f"PRAGMA foreign_key_list({q(t)})")}
                ok = True
                for variant in [1]:
                    data = {}
                    for _, name, typ, notnull, default, pk in cols:
                        if name in fks:
                            parent, pc = fks[name]
                            r = db.execute(f"SELECT {q(pc)} FROM {q(parent)} LIMIT 1").fetchone()
                            if r:
                                data[name] = r[0]
                            elif notnull:
                                ok = False
                        elif name == "is_sample":
                            data[name] = variant
                        elif name in ("data_base64", "signature_png"):
                            data[name] = base64.b64encode(f"SAMPLE file for {t}".encode()).decode()
                        elif name.endswith("_json"):
                            data[name] = "{}"
                        elif pk or (notnull and default is None):
                            if "INT" in typ.upper() or "REAL" in typ.upper():
                                data[name] = 1
                            else:
                                data[name] = f"sample-{t}" if pk or name.endswith("_id") else ("2026-12-31" if "date" in name else now)
                        if name in ("mime",):
                            data[name] = "image/jpeg"
                    if ok:
                        try:
                            insert(db, t, data)
                        except sqlite3.Error as e:
                            ok = False
                            skipped[t] = str(e)
                if ok:
                    skipped.pop(t, None)
                else:
                    remaining.append(t)
            pending = remaining

        # Make file restoration explicit even if generic insertion skipped these tables.
        insert(db, "attachments", dict(id="restore-attachment", entity="payment_proof", entity_id="restore-proof",
               storage_backend="d1_preview", filename="sample.jpg", mime="image/jpeg", bytes=12, created_at=now, is_sample=1))
        insert(db, "attachment_blobs", dict(attachment_id="restore-attachment",
               data_base64=base64.b64encode(b"SAMPLE proof").decode(), is_sample=1, created_at=now))
        checks(db)
        before = snapshot(db)
        db.execute("PRAGMA wal_checkpoint(FULL)")
        consistent = sqlite3.connect(":memory:")
        db.backup(consistent)
        backup.write_text("\n".join(consistent.iterdump()) + "\n")
        consistent.close()
        os.chmod(backup, 0o600)

        target = sqlite3.connect(restored, isolation_level=None)
        target.executescript(backup.read_text())
        # The dump is restored before enabling foreign keys; verify them afterward.
        target.execute("PRAGMA foreign_keys=ON")
        checks(target)
        after = snapshot(target)
        diffs = {t: [before.get(t, {}).get("count"), after.get(t, {}).get("count")]
                 for t in set(before) | set(after) if before.get(t, {}).get("count") != after.get(t, {}).get("count")}
        content_diffs = [t for t in before if before[t] != after.get(t)]
        assert not diffs, diffs
        assert not content_diffs, content_diffs

        def schema(conn):
            return conn.execute("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").fetchall()
        assert schema(db) == schema(target), "Restored schema differs"
        file_data = target.execute("SELECT data_base64 FROM attachment_blobs WHERE attachment_id='restore-attachment'").fetchone()[0]
        assert base64.b64decode(file_data) == b"SAMPLE proof"

        counts = {t: v["count"] for t, v in before.items()}
        result = {
            "source": "local migrated copy of live schema with synthetic data",
            "target": "separate local scratch SQLite database",
            "tables": len(counts),
            "rows_exported": sum(counts.values()),
            "rows_restored": sum(v["count"] for v in after.values()),
            "nonempty_tables": {t: n for t, n in counts.items() if n},
            "row_count_differences": diffs,
            "content_differences": content_diffs,
            "schema_matches": True,
            "file_content_verified": True,
            "integrity": "ok",
            "foreign_key_issues": 0,
            "backup_bytes": backup.stat().st_size,
            "backup_sha256": hashlib.sha256(backup.read_bytes()).hexdigest(),
            "generic_fixture_skipped": skipped,
        }
        target.close()
        for suffix in ["", "-wal", "-shm", "-journal"]:
            Path(str(restored) + suffix).unlink(missing_ok=True)
        result["restored_scratch_deleted"] = not restored.exists()
        db.close()
    result["temporary_directory_deleted"] = not tmp.exists()
    print(json.dumps(result, indent=2))

if __name__ == "__main__":
    main()
