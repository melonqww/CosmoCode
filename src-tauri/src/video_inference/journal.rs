//! Native write-ahead receipts for approved cloud video submissions. No credentials leave native code.
use super::*;
use rusqlite::{params, OptionalExtension};
use sha2::{Digest, Sha256};

const WINDOW_MS: u64 = 24 * 60 * 60 * 1000;
pub fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: String,
    pub chat_id: String,
    pub message_id: String,
    pub model: String,
    pub prompt: String,
    pub settings: Value,
    pub created: u64,
    fingerprint: String,
    body: Value,
    pub receipt: Option<(String, String)>,
    pub status: String,
}
fn db(root: &Path) -> Result<rusqlite::Connection, String> {
    let db = crate::storage::workspace_db(root).map_err(|_| "video_journal")?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS cloud_video_jobs(id TEXT PRIMARY KEY, data TEXT NOT NULL);",
    )
    .map_err(|_| "video_journal")?;
    Ok(db)
}
fn fp(key: &str) -> String {
    format!("{:x}", Sha256::digest(key.as_bytes()))
}
impl Job {
    pub fn create(root: &Path, r: &Request, key: &str, body: Value) -> Result<Self, String> {
        let message_id = r.message_id.clone().ok_or("video_scope")?;
        if !segment(&message_id)
            || !segment(&r.request_id)
            || !segment(&r.chat_id)
            || !r.approved_cloud
        {
            return Err("video_scope".into());
        }
        // Refuse a fresh paid submission for an unresolved slot in the same message.
        let db = db(root)?;
        let tx = db.unchecked_transaction().map_err(|_| "video_journal")?;
        let existing = {
            let mut stmt=tx.prepare("SELECT data FROM cloud_video_jobs WHERE json_extract(data,'$.chatId')=?1 AND json_extract(data,'$.messageId')=?2").map_err(|_|"video_journal")?;
            let rows = stmt
                .query_map(params![r.chat_id, message_id], |row| {
                    row.get::<_, String>(0)
                })
                .map_err(|_| "video_journal")?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|_| "video_journal")?
        };
        if existing.iter().any(|s| {
            serde_json::from_str::<Job>(s)
                .map_or(true, |j| j.status != "failed" && j.status != "cancelled")
        }) {
            return Err("video_existing_job".into());
        }
        let job = Self {
            id: r.request_id.clone(),
            chat_id: r.chat_id.clone(),
            message_id,
            model: r.model.clone(),
            prompt: r.prompt.clone(),
            settings: json!({"resolution":r.resolution,"aspect":r.aspect,"frames":r.frames,"fps":r.fps,"duration":r.duration,"seed":r.seed,"quality":r.quality}),
            created: now(),
            fingerprint: fp(key),
            body: if r.model.starts_with("api:openrouter:") {
                body
            } else {
                Value::Null
            },
            receipt: None,
            status: "submitting".into(),
        };
        job.scope_exists(root)?;
        tx.execute(
            "INSERT INTO cloud_video_jobs(id,data) VALUES(?1,?2)",
            params![
                job.id,
                serde_json::to_string(&job).map_err(|_| "video_journal")?
            ],
        )
        .map_err(|_| "video_journal")?;
        tx.commit().map_err(|_| "video_journal")?;
        Ok(job)
    }
    pub fn load(root: &Path, id: &str) -> Result<Self, String> {
        if !segment(id) {
            return Err("video_scope".into());
        }
        let raw = db(root)?
            .query_row("SELECT data FROM cloud_video_jobs WHERE id=?1", [id], |r| {
                r.get::<_, String>(0)
            })
            .optional()
            .map_err(|_| "video_journal")?
            .ok_or("video_job_missing")?;
        let j: Self = serde_json::from_str(&raw).map_err(|_| "video_journal")?;
        if j.id != id || !segment(&j.chat_id) || !segment(&j.message_id) {
            return Err("video_scope".into());
        }
        Ok(j)
    }
    pub fn authorize(&self, key: &str) -> Result<(), String> {
        if fp(key) != self.fingerprint {
            return Err("video_job_key_changed".into());
        }
        Ok(())
    }
    pub fn retry_body(&self, key: &str) -> Result<Value, String> {
        self.authorize(key)?;
        let t = now();
        if self.receipt.is_some()
            || !self.model.starts_with("api:openrouter:")
            || t < self.created
            || t - self.created >= WINDOW_MS
            || self.body.is_null()
        {
            return Err("video_job_outcome_unknown".into());
        }
        Ok(self.body.clone())
    }

    pub fn accepted(&mut self, root: &Path, id: String, url: String) -> Result<(), String> {
        let receipt = serde_json::to_string(&(id, url)).map_err(|_| "video_journal")?;
        db(root)?.execute("UPDATE cloud_video_jobs SET data=json_set(data,'$.receipt',json(?2),'$.body',NULL,'$.status',CASE WHEN json_extract(data,'$.status') IN ('paused','suspended') THEN json_extract(data,'$.status') ELSE 'accepted' END) WHERE id=?1",params![self.id,receipt]).map_err(|_|"video_journal")?;
        *self = Self::load(root, &self.id)?;
        Ok(())
    }
    pub fn mark(&mut self, root: &Path, status: &str) -> Result<(), String> {
        let sql = if matches!(status, "completed" | "failed" | "cancelled" | "unknown") {
            "UPDATE cloud_video_jobs SET data=json_set(data,'$.status',?2,'$.body',NULL) WHERE id=?1"
        } else {
            "UPDATE cloud_video_jobs SET data=json_set(data,'$.status',?2) WHERE id=?1"
        };
        db(root)?
            .execute(sql, params![self.id, status])
            .map_err(|_| "video_journal")?;
        *self = Self::load(root, &self.id)?;
        Ok(())
    }
    pub fn scope_exists(&self, root: &Path) -> Result<(), String> {
        let db = rusqlite::Connection::open_with_flags(
            root.join("database/chat-history.sqlite3"),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .map_err(|_| "video_scope")?;
        db.busy_timeout(Duration::from_secs(5))
            .map_err(|_| "video_scope")?;
        let exists:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM messages WHERE chat_id=?1 AND id=?2 AND role='assistant')",params![self.chat_id,self.message_id],|r|r.get(0)).map_err(|_|"video_scope")?;
        if !exists {
            return Err("video_scope".into());
        }
        Ok(())
    }
}

pub fn public_jobs(root: &Path) -> Result<Vec<Value>, String> {
    let db = db(root)?;
    let mut stmt=db.prepare("SELECT id,json_extract(data,'$.chatId'),json_extract(data,'$.messageId'),json_extract(data,'$.model'),json_extract(data,'$.status'),json_type(data,'$.receipt')='array',json_extract(data,'$.created') FROM cloud_video_jobs ORDER BY CASE WHEN json_extract(data,'$.status') IN ('completed','failed','cancelled') THEN 1 ELSE 0 END,json_extract(data,'$.created') DESC LIMIT 200").map_err(|_|"video_journal")?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, bool>(5)?,
                r.get::<_, i64>(6)? as u64,
            ))
        })
        .map_err(|_| "video_journal")?;
    let history = rusqlite::Connection::open_with_flags(
        root.join("database/chat-history.sqlite3"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .map_err(|_| "video_scope")?;
    history
        .busy_timeout(Duration::from_secs(5))
        .map_err(|_| "video_scope")?;
    let mut results = vec![];
    for row in rows {
        let (id, chat, message, model, status, receipt, created) =
            row.map_err(|_| "video_journal")?;
        if !segment(&id) || !segment(&chat) || !segment(&message) {
            continue;
        }
        let exists:bool=history.query_row("SELECT EXISTS(SELECT 1 FROM messages WHERE chat_id=?1 AND id=?2 AND role='assistant')",params![chat,message],|r|r.get(0)).map_err(|_|"video_scope")?;
        if exists {
            let expired = !receipt
                && (model == GOOGLE_MODEL
                    || now() < created
                    || now().saturating_sub(created) >= WINDOW_MS);
            results.push(json!({"id":id,"chatId":chat,"messageId":message,"model":model,"status":if expired && !matches!(status.as_str(),"completed"|"failed"|"cancelled"){"unknown"}else{&status},"hasReceipt":receipt,"created":created}));
        }
    }
    Ok(results)
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    pub fn fixture(id: &str, model: &str) -> (PathBuf, Request) {
        let root = std::env::temp_dir().join(format!(
            "cosmocode-video-journal-{}-{}-{}",
            std::process::id(),
            id,
            now()
        ));
        fs::create_dir_all(root.join("database")).unwrap();
        rusqlite::Connection::open(root.join("database/workspace.sqlite3")).unwrap();
        let hist = rusqlite::Connection::open(root.join("database/chat-history.sqlite3")).unwrap();
        hist.execute_batch("CREATE TABLE messages(chat_id TEXT,id TEXT,role TEXT); INSERT INTO messages VALUES('child-chat','assistant-msg','assistant');").unwrap();
        (
            root,
            Request {
                request_id: id.into(),
                chat_id: "child-chat".into(),
                message_id: Some("assistant-msg".into()),
                model: model.into(),
                prompt: "silent abstract sphere".into(),
                aspect: "16:9".into(),
                resolution: "720p".into(),
                frames: None,
                fps: None,
                duration: Some(3),
                steps: None,
                guidance: None,
                seed: None,
                threads: None,
                quality: None,
                reference_image: None,
                approved_cloud: true,
            },
        )
    }
    #[test]
    fn durable_scope_credential_and_expiry() {
        let (root, mut r) = fixture("orig", "api:openrouter:test/video");
        let body = json!({"model":"test/video","prompt":"silent","duration":3});
        let mut j = Job::create(&root, &r, "fake-key", body.clone()).unwrap();
        drop(j);
        j = Job::load(&root, "orig").unwrap();
        assert_eq!(j.retry_body("fake-key").unwrap(), body);
        assert_eq!(
            j.retry_body("different").unwrap_err(),
            "video_job_key_changed"
        );
        r.request_id = "second".into();
        assert_eq!(
            Job::create(&root, &r, "fake-key", body.clone())
                .err()
                .unwrap(),
            "video_existing_job"
        );
        j.mark(&root, "paused").unwrap();
        assert_eq!(j.retry_body("fake-key").unwrap(), body);
        j.accepted(
            &root,
            "abc".into(),
            "https://openrouter.ai/api/v1/videos/abc".into(),
        )
        .unwrap();
        assert_eq!(j.status, "paused");
        assert!(j.body.is_null());
        assert!(j.retry_body("fake-key").is_err());
        let rows = public_jobs(&root).unwrap();
        assert_eq!(rows[0]["chatId"], "child-chat");
        assert_eq!(rows[0]["messageId"], "assistant-msg");
        assert!(!rows[0].to_string().contains("fake-key"));
        assert!(rows[0].get("body").is_none());
        let hist = rusqlite::Connection::open(root.join("database/chat-history.sqlite3")).unwrap();
        hist.execute("DELETE FROM messages", []).unwrap();
        drop(hist);
        assert!(j.scope_exists(&root).is_err());
        assert!(public_jobs(&root).unwrap().is_empty());
        fs::remove_dir_all(root).unwrap();
        let (root, r) = fixture("expiry", "api:openrouter:test/video");
        let j = Job::create(&root, &r, "fake-key", body.clone()).unwrap();
        db(&root)
            .unwrap()
            .execute(
                "UPDATE cloud_video_jobs SET data=json_set(data,'$.created',?1)",
                [(now() - WINDOW_MS) as i64],
            )
            .unwrap();
        let j = Job::load(&root, &j.id).unwrap();
        assert_eq!(
            j.retry_body("fake-key").unwrap_err(),
            "video_job_outcome_unknown"
        );
        assert_eq!(public_jobs(&root).unwrap()[0]["status"], "unknown");
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn google_without_receipt_never_replays() {
        let (root, r) = fixture("google-lost", GOOGLE_MODEL);
        let j = Job::create(
            &root,
            &r,
            "fake-key",
            json!({"model":"gemini-omni-1.2-flash"}),
        )
        .unwrap();
        assert!(j.retry_body("fake-key").is_err());
        assert_eq!(public_jobs(&root).unwrap()[0]["status"], "unknown");
        fs::remove_dir_all(root).unwrap();
    }
}
