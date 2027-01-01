"""Add one stateless, explicitly marked bond template in the disposable research build."""

SUPPORTS_MEMBERS = True

_SOURCE = "crates/effects/src/synergies/mod.rs"
_NEW = """    // Reuse the existing membership and stat formula, retaining the new bond ID.
    let mut member_handlers: Vec<(&str, Handler)> = Vec::new();
"""
_HANDLER = """        if id.starts_with("custom_") {
            let def = &data["synergies"][id];
            let buffs = list(&def["buffs"]);
            if def["weishuCustom"]["template"] != "soloShip"
                || def["core"] != false
                || buffs.len() != 1 || buffs[0]["key"] != "env_gbuff_new"
                || !["atk", "max_hp", "sp"].iter()
                    .all(|k| buffs[0]["p"][*k].as_f64().is_some_and(|x| x.is_finite() && x >= 0.))
            {
                return Err(unsupported("custom synergy", id));
            }
            member_handlers.push((id.as_str(), solo::apply as Handler));
            continue;
        }
"""


def integrate(path: str, data: bytes) -> bytes:
    if path != _SOURCE:
        return data
    source = data.decode("utf-8")
    # The staged checkout may retain CRLF line endings on Windows.
    line = "\r\n" if "\r\n" in source else "\n"
    source = source.replace("\r\n", "\n")
    scan = "    for (id, bond) in fields(bonds) {"
    check = "        if lookup(id).is_none()"
    run = "    for &(id, handler) in HANDLERS {"
    for before, after in (
        (scan, _NEW + scan),
        (check, _HANDLER + check),
        (run, "    for (id, handler) in HANDLERS.iter().copied().chain(member_handlers) {"),
    ):
        if source.count(before) != 1:
            raise RuntimeError(f"Unsupported research member hook boundary: {before}")
        source = source.replace(before, after)
    return source.replace("\n", line).encode()
