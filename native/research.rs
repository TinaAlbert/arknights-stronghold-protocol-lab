//! Optional research hooks for one immutable Season per simcore match process.
//! Only a previously computed *identical* single-player ordinary field can be reused.
//! No caller may submit a fabricated result. All paths use Flow's normal settlement.
use crate::fields::FieldSettlement;
use serde_json::{Value, json};
use simcore::field::FieldInput;
use std::{
    cell::RefCell,
    collections::{HashMap, VecDeque},
    sync::Arc,
    time::Instant,
};

const MAX_ENTRIES: usize = 512;
const MAX_HISTORY: usize = 32;
const MAX_CAPTURE_BYTES: usize = 8 * 1024 * 1024;
const MAX_CACHE_BYTES: usize = 32 * 1024 * 1024;

#[derive(Default)]
struct Ledger {
    capacity: usize,
    capture: bool,
    enabled: bool,
    hits: usize,
    computed: usize,
    bypass: usize,
    evictions: usize,
    dropped: usize,
    used: usize,
    trace_bytes: usize,
    elapsed: u128,
    order: VecDeque<(Arc<[u8]>, usize)>,
    stored: HashMap<Arc<[u8]>, Vec<FieldSettlement>>,
    trace: VecDeque<(Value, usize)>,
}

thread_local! {
    static STATE: RefCell<Ledger> = RefCell::new(Ledger::default());
}

pub fn configure(entries: usize, capture: bool) -> Result<Value, String> {
    if entries > MAX_ENTRIES {
        return Err(format!("entries cannot exceed {MAX_ENTRIES}"));
    }
    STATE.with_borrow_mut(|s| {
        *s = Ledger {capacity: entries, enabled: true, capture, ..Ledger::default()};
    });
    Ok(json!({"research":1, "entries":entries, "capture":capture}))
}

pub fn readback() -> Value {
    STATE.with_borrow_mut(|s| {
        s.trace_bytes = 0;
        let events: Vec<_> = s.trace.drain(..).map(|(v,_)|v).collect();
        json!({"research":1, "enabled":s.enabled, "hits":s.hits,
            "computed":s.computed, "bypassed":s.bypass, "evictions":s.evictions,
            "capacity":s.capacity, "size":s.stored.len(), "payload_bytes":s.used,
            "elapsed_us":s.elapsed, "dropped":s.dropped, "events":events})
    })
}

pub(crate) struct Probe {
    key: Option<Arc<[u8]>>,
    spec: Option<Vec<Value>>,
    start: Instant,
    cached: bool,
    round: i32,
    eligible: bool,
}

fn spec(input: &FieldInput) -> Value {
    let mut v = input.header().clone();
    v["players"] = json!(input.players());
    v["spawns"] = json!(input.spawns());
    v["seed"] = json!(input.seed());
    v
}

pub(crate) fn begin(fields: &[FieldInput], round: i32, ordinary_solo: bool) -> Option<Probe> {
    STATE.with_borrow(|s| {
        if !s.enabled {return None}
        let eligible = ordinary_solo && fields.len() == 1 && fields[0].players().len() == 1;
        let start = Instant::now();
        let key = if eligible && s.capacity > 0 {
            let f = &fields[0];
            // Preserve JSON key ordering and every floating-point value. HashMap compares
            // complete bytes, never a shortened state ID or the policy's partial view.
            serde_json::to_vec(&(round, f.header(), f.seed(), f.players(), f.spawns()))
                .ok().map(Arc::<[u8]>::from)
        } else { None };
        let spec = s.capture.then(|| fields.iter().map(spec).collect());
        Some(Probe {key,spec,start,cached:false,round,eligible})
    })
}

impl Probe {
    pub(crate) fn lookup(&mut self) -> Option<Vec<FieldSettlement>> {
        let key = self.key.as_ref()?;
        let found = STATE.with_borrow(|s|s.stored.get(key).cloned());
        self.cached = found.is_some();
        found
    }

    pub(crate) fn finish(self, results: &[FieldSettlement]) {
        let valid = results.iter().all(|r| r.result.valid() && r.result.errors() == 0);
        let micros = self.start.elapsed().as_micros();
        STATE.with_borrow_mut(|s| {
            s.elapsed += micros;
            if self.cached {s.hits += 1} else {s.computed += 1}
            if !self.eligible {s.bypass += 1}
            let mut reports = None;
            if !self.cached && valid && let Some(key) = self.key {
                let values: Vec<_> = results.iter().map(|x|x.result.to_value()).collect();
                let size = key.len() + serde_json::to_vec(&values).map_or(MAX_CACHE_BYTES, |v|v.len());
                if size <= MAX_CACHE_BYTES {
                    while s.order.len() >= s.capacity || s.used + size > MAX_CACHE_BYTES {
                        let Some((old,bytes)) = s.order.pop_front() else {break};
                        s.stored.remove(&old);
                        s.used -= bytes;
                        s.evictions += 1;
                    }
                    s.used += size;
                    s.order.push_back((key.clone(),size));
                    s.stored.insert(key,results.to_vec());
                }
                reports = Some(values);
            }
            if let Some(fields) = self.spec {
                let reports = reports.unwrap_or_else(||results.iter().map(|x| x.result.to_value()).collect());
                let event = json!({"round":self.round, "source":if self.cached {"exact_cache"} else {"detailed"},
                    "eligible":self.eligible, "valid":valid, "elapsed_us":micros,
                    "fields":fields, "reports":reports});
                let size = serde_json::to_vec(&event).map_or(MAX_CAPTURE_BYTES+1,|v|v.len());
                if size > MAX_CAPTURE_BYTES {s.dropped+=1;return}
                while s.trace.len() >= MAX_HISTORY || s.trace_bytes + size > MAX_CAPTURE_BYTES {
                    let Some((_,bytes))=s.trace.pop_front() else {break};
                    s.trace_bytes -= bytes;
                    s.dropped += 1;
                }
                s.trace.push_back((event,size));
                s.trace_bytes += size;
            }
        });
    }
}
