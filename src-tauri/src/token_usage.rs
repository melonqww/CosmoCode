use serde_json::{json, Value};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::Emitter;

static NEXT: AtomicU64 = AtomicU64::new(0);
/// One record per physical inference request, including native finalization.
pub struct Meter {
    app: tauri::AppHandle,
    record: Value,
    finished: bool,
    measurement: Value,
    samples: std::collections::VecDeque<std::time::Instant>,
    first: Option<std::time::Instant>,
    published: std::time::Instant,
}
impl Meter {
    pub fn start(
        app: &tauri::AppHandle,
        request: &str,
        model: &str,
        purpose: &str,
        reasoning: bool,
        context: u32,
        measurement: Value,
    ) -> Self {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        let record = json!({"id":format!("{now}-{}",NEXT.fetch_add(1,Ordering::Relaxed)),"requestId":request,"model":model,"purpose":purpose,"reasoning":reasoning,"contextLimit":context,"startedAt":now,"status":"running","inputTokens":null,"outputTokens":null});
        let _ = app.emit("cosmocode-token-usage", &record);
        Self {
            app: app.clone(),
            record,
            finished: false,
            measurement,
            samples: Default::default(),
            first: None,
            published: std::time::Instant::now(),
        }
    }
    pub fn complete(&mut self, value: &Value) {
        if self.finished {
            return;
        }
        if value["done"] != true {
            if self.record["source"] == "api" {
                return;
            }
            let has_output = ["content", "thinking"].iter().any(|key| {
                value["message"][key]
                    .as_str()
                    .is_some_and(|text| !text.is_empty())
            });
            if !has_output {
                return;
            }
            let now = std::time::Instant::now();
            let first = *self.first.get_or_insert(now);
            self.samples.push_back(now);
            while self
                .samples
                .front()
                .is_some_and(|time| now.duration_since(*time).as_secs_f64() > 1.0)
            {
                self.samples.pop_front();
            }
            if self.published.elapsed().as_millis() >= 250 && first.elapsed().as_millis() >= 250 {
                self.record["liveTokensPerSecond"] =
                    json!(self.samples.len() as f64 / first.elapsed().as_secs_f64().min(1.0));
                self.record["speedUpdatedAt"] = json!(std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as u64);
                self.published = now;
                let _ = self.app.emit("cosmocode-token-usage", &self.record);
            }
            return;
        }
        apply_counts(&mut self.record, value);
        if self.record["source"] == "api" {
            self.record["estimatedCostUSD"] = estimate_cost(
                &self.measurement["apiPricing"],
                &self.record["inputTokens"],
                &self.record["outputTokens"],
                value["cached_input_tokens"].as_u64(),
            )
            .map_or(Value::Null, Value::from);
            self.record["confirmedCostUSD"] =
                extract_confirmed_cost(value).map_or(Value::Null, Value::from);
        }
        if (self.record["purpose"] == "chat" || self.record["purpose"] == "calibration")
            && self.record["source"] != "api"
        {
            if let (Some(tokens), Some(ms)) = (
                self.record["outputTokens"].as_u64(),
                self.record["generationMs"].as_f64(),
            ) {
                let now = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as u64;
                let mut measurement = self.measurement.clone();
                if let Some(prompt) = self.record["inputTokens"].as_u64() {
                    measurement["promptTokens"] = json!(prompt);
                }
                if let Err(reason) = crate::model_speed::save(
                    &self.app,
                    self.record["id"].as_str().unwrap_or(""),
                    &measurement,
                    tokens,
                    ms,
                    now,
                ) {
                    self.record["speedSaveError"] = json!(reason);
                }
            }
        }
        self.finished = true;
        let _ = self.app.emit("cosmocode-token-usage", &self.record);
    }
    // Image billing is not equivalent to text-token pricing. Keep unknown prices unknown.
    pub fn mark_image_api(&mut self) {
        self.record["source"] = json!("api");
        self.measurement["apiPricing"] = Value::Null;
    }
    pub fn mark_api(&mut self, base: &str, model: &str) {
        self.record["source"] = json!("api");
        self.measurement["apiPricing"] = crate::models_registry::lookup(base, model)
            .and_then(|entry| entry.get("pricing").cloned())
            .unwrap_or(Value::Null);
    }
}
fn extract_confirmed_cost(value: &Value) -> Option<f64> {
    value["confirmed_cost_usd"]
        .as_f64()
        .filter(|v| v.is_finite() && *v >= 0.0)
}
fn estimate_cost(
    pricing: &Value,
    input: &Value,
    output: &Value,
    cached: Option<u64>,
) -> Option<f64> {
    let input = input.as_u64()?;
    let output = output.as_u64()?;
    let rate = |side: &str| -> Option<(f64, Option<f64>)> {
        let mut band = &pricing["text"][side];
        if let Some(overrides) = band["overrides"].as_array() {
            for candidate in overrides {
                let condition = &candidate["when"]["context"];
                if let Some(rules) = condition.as_object().filter(|_| {
                    candidate["when"]
                        .as_object()
                        .is_some_and(|fields| fields.len() == 1)
                }) {
                    if !rules.is_empty()
                        && rules.iter().all(|(op, value)| {
                            value.as_f64().is_some_and(|bound| match op.as_str() {
                                "gt" => (input as f64) > bound,
                                "gte" => (input as f64) >= bound,
                                "lt" => (input as f64) < bound,
                                "lte" => (input as f64) <= bound,
                                _ => false,
                            })
                        })
                    {
                        band = candidate;
                    }
                }
            }
        }
        Some((
            band["price"]
                .as_f64()
                .filter(|v| v.is_finite() && *v >= 0.0)?,
            band["cache"]["read"]
                .as_f64()
                .filter(|v| v.is_finite() && *v >= 0.0),
        ))
    };
    let (input_rate, cache_rate) = rate("input")?;
    let (output_rate, _) = rate("output")?;
    let cache_count = cached.unwrap_or(0).min(input);
    let cost = ((input - cache_count) as f64 * input_rate
        + cache_count as f64 * cache_rate.unwrap_or(input_rate)
        + output as f64 * output_rate)
        / 1_000_000.0;
    if cost.is_finite() {
        Some(cost)
    } else {
        None
    }
}
fn apply_counts(record: &mut Value, value: &Value) {
    record["inputTokens"] = value["prompt_eval_count"]
        .as_u64()
        .map_or(Value::Null, Value::from);
    record["outputTokens"] = value["eval_count"]
        .as_u64()
        .map_or(Value::Null, Value::from);
    record["status"] = json!(if record["inputTokens"].is_number()
        && record["outputTokens"].is_number()
    {
        "completed"
    } else {
        "incomplete"
    });
    record["cachedInputTokens"] = value["cached_input_tokens"].clone();
    record["newInputTokens"] = value["new_input_tokens"].clone();
    record["draftTokens"] = value["draft_tokens"].clone();
    record["acceptedDraftTokens"] = value["accepted_draft_tokens"].clone();
    for (source, target) in [
        ("total_duration", "durationMs"),
        ("load_duration", "loadMs"),
        ("prompt_eval_duration", "prefillMs"),
        ("eval_duration", "generationMs"),
        ("time_to_first_token_ns", "timeToFirstTokenMs"),
    ] {
        record[target] = value[source]
            .as_u64()
            .map_or(Value::Null, |n| json!(n as f64 / 1_000_000.0));
    }
}
impl Drop for Meter {
    fn drop(&mut self) {
        if !self.finished {
            self.record["status"] = json!("incomplete");
            let _ = self.app.emit("cosmocode-token-usage", &self.record);
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cost_counts_tiers_cache_and_missing() {
        let price = json!({"text":{"input":{"price":2,"cache":{"read":0.5},"overrides":[{"when":{"context":{"gt":200000}},"price":4}]},"output":{"price":10}}});
        assert_eq!(
            estimate_cost(&price, &json!(100000), &json!(20000), None),
            Some(0.4)
        );
        assert_eq!(
            estimate_cost(&price, &json!(300000), &json!(0), None),
            Some(1.2)
        );
        assert_eq!(
            estimate_cost(&price, &json!(100000), &json!(0), Some(100000)),
            Some(0.05)
        );
        assert!(estimate_cost(&price, &Value::Null, &json!(0), None).is_none());
        assert_eq!(
            estimate_cost(
                &json!({"text":{"input":{"price":0},"output":{"price":0}}}),
                &json!(100),
                &json!(100),
                None
            ),
            Some(0.0)
        );
    }
    #[test]
    fn actual_counts_and_missing_counts_differ() {
        let mut record = json!({});
        apply_counts(
            &mut record,
            &json!({"done":true,"prompt_eval_count":0,"eval_count":9,"eval_duration":2_000_000}),
        );
        assert_eq!(record["status"], "completed");
        assert_eq!(record["inputTokens"], 0);
        assert_eq!(record["generationMs"], 2.0);
        apply_counts(&mut record, &json!({"done":true}));
        assert_eq!(record["status"], "incomplete");
        assert!(record["inputTokens"].is_null());
        assert_eq!(
            extract_confirmed_cost(&json!({"confirmed_cost_usd": 0.0042})),
            Some(0.0042)
        );
        assert_eq!(
            extract_confirmed_cost(&json!({"confirmed_cost_usd": -1.0})),
            None
        );
    }
}
