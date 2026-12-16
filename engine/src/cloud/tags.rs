//! The workspace's tag list as Library's file list holds it: its
//! `tags`, which say which of a note's frontmatter lines are tags and which
//! values each takes. The rules are src/tags.ts's, and the worker refuses a
//! change whose list breaks them (cloud-worker/src/manifest.ts) — which
//! would stop this device's sync — so nothing goes up from here that it
//! would refuse. And a note's tags, as its frontmatter's lines hold them:
//! what the Mac's search reads, and whom a note's person tags name. Held to
//! verify-harness/tags-fixture.json with src/tags.ts: change both.
//!
//! A change made on this device is queued (`TagOp`, kept in the shared
//! section's state) and folded over the tags as the list has them when the
//! write lands, the way a published page is: two changes of one tag at once,
//! and the later one wins.

use serde::{Deserialize, Serialize};

use super::mentions::fold_name;
use unicode_properties::{GeneralCategoryGroup, UnicodeGeneralCategory};

use super::parse_u32;

/* ---------- Limits (src/tags.ts, read by build.rs) ---------- */

pub const NAME_MAX: usize = parse_u32(env!("DOKLIN_TAG_NAME_MAX")) as usize;
pub const VALUE_MAX: usize = parse_u32(env!("DOKLIN_TAG_VALUE_MAX")) as usize;
pub const DESC_MAX: usize = parse_u32(env!("DOKLIN_TAG_DESC_MAX")) as usize;
pub const TAGS_MAX: usize = parse_u32(env!("DOKLIN_TAG_TAGS_MAX")) as usize;
pub const VALUES_MAX: usize = parse_u32(env!("DOKLIN_TAG_VALUES_MAX")) as usize;

/* ---------- Wire types ---------- */

/// A tag of the list: its name, what a note can hold for it, and what that
/// means, for the people and agents who set it. A choice tag (no `kind`)
/// has its values, in order; any other kind has none (`TagKind`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TagDef {
    pub name: String,
    pub values: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desc: Option<String>,
    /// Kept as the list spells it, so a kind a newer app knows goes back
    /// up as it came: `tag_problem` says which this one knows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

/// The kinds of tag besides a choice tag (`TagKind`, src/tags.ts): a day, a
/// person, and the four every document has without anybody writing them,
/// with the one name each has (`AUTO_NAMES`) and what it shows.
pub const DATE: &str = "date";
pub const PERSON: &str = "person";
const AUTO: [(&str, &str, &str); 4] = [
    ("created", "Created", "when a document was made"),
    ("createdBy", "Created by", "who made a document"),
    ("edited", "Edited", "when a document last changed"),
    ("editedBy", "Edited by", "who last changed a document"),
];

/// The automatic tag of `kind`: its name and what it shows.
fn auto_of(kind: Option<&str>) -> Option<(&'static str, &'static str)> {
    let kind = kind?;
    AUTO.iter().find(|(k, _, _)| *k == kind).map(|(_, name, says)| (*name, *says))
}

/// A change of the tags this device owes the list. Kept, in order, until
/// a change the domain took carries it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum TagOp {
    /// The tag that was `at` — or a new one, when none is called that — is
    /// now `def`.
    Set { at: String, def: TagDef },
    Remove { name: String },
}

impl TagOp {
    /// The list with this change made (`withTag`, `withoutTag`).
    pub fn apply(&self, list: &[TagDef]) -> Vec<TagDef> {
        match self {
            TagOp::Set { at, def } => with_tag(list, at, def),
            TagOp::Remove { name } => without_tag(list, name),
        }
    }
}

/* ---------- The rules ---------- */

fn same(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

/// What JavaScript's `trim` takes off — its white space and line ends,
/// which are not quite Rust's.
fn js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}'
            | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'
    )
}

/// The tag of `list` called `name`, whatever its case.
pub fn tag<'a>(list: &'a [TagDef], name: &str) -> Option<&'a TagDef> {
    list.iter().find(|d| same(&d.name, name))
}

/// `\p{L}` or `\p{N}`.
fn letter_or_digit(c: char) -> bool {
    matches!(c.general_category_group(), GeneralCategoryGroup::Letter | GeneralCategoryGroup::Number)
}

/// Why `name` can't be a tag's name in `list` (a sentence), or None.
/// `except` is the tag being renamed, whose own name doesn't count.
pub fn name_problem(name: &str, list: &[TagDef], except: Option<&str>) -> Option<String> {
    let mut chars = name.chars();
    let Some(first) = chars.next() else { return Some("A tag needs a name.".into()) };
    if name.chars().count() > NAME_MAX {
        return Some(format!("A tag's name can be {} characters at most.", NAME_MAX));
    }
    let shaped = letter_or_digit(first)
        && chars.all(|c| letter_or_digit(c) || c == ' ' || c == '_' || c == '-')
        && !name.ends_with(' ');
    if !shaped {
        return Some(
            "A tag's name holds letters, digits, spaces, _ and -, and starts and ends with a letter or a digit.".into(),
        );
    }
    let trimmed = name.trim_matches(js_space);
    if let Some((_, own, says)) = AUTO.iter().find(|(_, own, _)| same(own, trimmed)) {
        return Some(format!("{} is the tag that shows {}: give this one another name.", own, says));
    }
    list.iter()
        .find(|d| same(&d.name, name) && !except.is_some_and(|e| same(&d.name, e)))
        .map(|taken| format!("There's already a tag called {}.", taken.name))
}

/// Why `value` can't be a value beside `others` (a sentence), or None.
pub fn value_problem(value: &str, others: &[String]) -> Option<String> {
    if value.is_empty() {
        return Some("A value can't be empty.".into());
    }
    if value.chars().count() > VALUE_MAX {
        return Some(format!("A value can be {} characters at most.", VALUE_MAX));
    }
    if value.chars().any(|c| c <= '\u{1f}' || c == '\u{7f}') {
        return Some("A value is one line of text.".into());
    }
    if value.trim_matches(js_space) != value {
        return Some("A value can't start or end with a space.".into());
    }
    others.iter().find(|o| same(o, value)).map(|twin| format!("{} is there twice.", twin))
}

/// Why `def` can't be a tag beside the others of `list` (a sentence), or
/// None. `except` is the tag being renamed, whose own name doesn't count.
pub fn tag_problem(def: &TagDef, list: &[TagDef], except: Option<&str>) -> Option<String> {
    let kind = def.kind.as_deref();
    let auto = auto_of(kind);
    if kind.is_some() && kind != Some(DATE) && kind != Some(PERSON) && auto.is_none() {
        return Some("A tag takes one of its values, a date or a person.".into());
    }
    if let Some((own, says)) = auto {
        if def.name != own {
            return Some(format!("The tag that shows {} is called {}.", says, own));
        }
        if list.iter().any(|d| same(&d.name, own) && !except.is_some_and(|e| same(&d.name, e))) {
            return Some(format!("{} is already shown.", own));
        }
    } else if let Some(named) = name_problem(&def.name, list, except) {
        return Some(named);
    }
    match kind {
        None if def.values.is_empty() => return Some("A tag needs at least one value.".into()),
        Some(DATE) if !def.values.is_empty() => return Some("A date tag has no values: a note holds a day.".into()),
        Some(PERSON) if !def.values.is_empty() => {
            return Some("A person tag has no values: a note holds a person.".into());
        }
        Some(_) if auto.is_some() && !def.values.is_empty() => return Some(format!("{} has no values.", def.name)),
        _ => {}
    }
    if def.values.len() > VALUES_MAX {
        return Some(format!("A tag can have {} values at most.", VALUES_MAX));
    }
    for (i, value) in def.values.iter().enumerate() {
        if let Some(wrong) = value_problem(value, &def.values[..i]) {
            return Some(wrong);
        }
    }
    if def.desc.as_ref().is_some_and(|d| d.chars().count() > DESC_MAX) {
        return Some(format!("What a tag's values mean can be {} characters at most.", DESC_MAX));
    }
    None
}

/// Why a workspace's list can't be `list` (a sentence naming the tag), or
/// None: what the worker refuses a list's `tags` for.
pub fn list_problem(list: &[TagDef]) -> Option<String> {
    if list.len() > TAGS_MAX {
        return Some(format!("A workspace can have {} tags at most.", TAGS_MAX));
    }
    list.iter()
        .enumerate()
        .find_map(|(i, def)| tag_problem(def, &list[..i], None).map(|wrong| format!("{}: {}", def.name, wrong)))
}

/// A tag as somebody typed it: the name and each value trimmed, and what
/// the values mean trimmed, gone when there is nothing.
pub fn cleaned(def: TagDef) -> TagDef {
    let trim = |s: &str| s.trim_matches(js_space).to_string();
    TagDef {
        name: trim(&def.name),
        values: def.values.iter().map(|v| trim(v)).collect(),
        desc: def.desc.map(|d| trim(&d)).filter(|d| !d.is_empty()),
        kind: def.kind,
    }
}

/* ---------- Changing the list ---------- */

/// The list with the tag that was `at` now `def` — in its place, or at the
/// end when no tag is called `at` — and no other tag of `def`'s name.
pub fn with_tag(list: &[TagDef], at: &str, def: &TagDef) -> Vec<TagDef> {
    let i = list.iter().position(|d| same(&d.name, at));
    let mut out: Vec<TagDef> = Vec::with_capacity(list.len() + 1);
    for (j, d) in list.iter().enumerate() {
        if Some(j) == i {
            out.push(def.clone());
        } else if !same(&d.name, &def.name) {
            out.push(d.clone());
        }
    }
    if i.is_none() {
        out.push(def.clone());
    }
    out
}

/// The list without the tag called `name`.
pub fn without_tag(list: &[TagDef], name: &str) -> Vec<TagDef> {
    list.iter().filter(|d| !same(&d.name, name)).cloned().collect()
}

/// `list` with `ops` made in order — each that leaves it whole. One that
/// wouldn't (two devices taking the last place in a full list at once) is
/// passed over.
pub fn folded(list: &[TagDef], ops: &[TagOp]) -> Vec<TagDef> {
    let mut out = list.to_vec();
    for op in ops {
        let next = op.apply(&out);
        if list_problem(&next).is_none() {
            out = next;
        }
    }
    out
}

/* ---------- A note's tags ----------
   The unindented `key: value` lines of a note's frontmatter block, and
   whether a note has the tags a search asks for: what the Mac's search
   reads (src-tauri, `search_workspace`) and what says whom a note's person
   tags name. `keyedLines`, `valueHolds` and `matchesTags` in src/tags.ts:
   change both. The tag list is not read here: the search box splits its
   text into words and tag tokens (`searchQuery`) and sends the tokens on
   their own, spelled as the list spells them. */

/// A search's tag token: a note's tag holds `value`, or (None) the note has
/// the tag at all. With `op`: `!=`, another value; else a date tag's, the
/// note's day is before or after `value`, a day written "2026-12-20". With
/// `person`: a person tag's, or Created by's or Edited by's, the member id
/// of the person `value` names, as whoever asks found them; a line holds it
/// when the record its name is filed under is that person's. With `span`:
/// Created's or Edited's, when the day `value` begins and the next one does
/// where the asker is, in ms: a time is compared with that whole day.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct TagFilter {
    pub name: String,
    pub value: Option<String>,
    #[serde(default)]
    pub op: Option<TagCompare>,
    #[serde(default)]
    pub person: Option<String>,
    #[serde(default)]
    pub span: Option<[i64; 2]>,
}

/// How a filter compares (`TagCompare`, src/tags.ts).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum TagCompare {
    #[serde(rename = "!=")]
    Other,
    #[serde(rename = "<")]
    Before,
    #[serde(rename = "<=")]
    NotAfter,
    #[serde(rename = ">")]
    After,
    #[serde(rename = ">=")]
    NotBefore,
}

/// Whether `value` is a day written "2026-12-20" that exists (`dayOfIso`,
/// src/docDates.ts).
pub fn is_day(value: &str) -> bool {
    let b = value.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let digits = |r: std::ops::Range<usize>| -> Option<u32> {
        b[r].iter().try_fold(0u32, |n, c| c.is_ascii_digit().then(|| n * 10 + u32::from(c - b'0')))
    };
    let (Some(year), Some(month), Some(day)) = (digits(0..4), digits(5..7), digits(8..10)) else {
        return false;
    };
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    (1..=days).contains(&day)
}

/// Whether the day `held` is `op` the day `asked` (`dayHolds`, src/tags.ts):
/// both must be days written "2026-12-20", which compare as text.
fn day_holds(held: &str, op: TagCompare, asked: &str) -> bool {
    if !is_day(held) || !is_day(asked) {
        return false;
    }
    match op {
        TagCompare::Other => held != asked,
        TagCompare::Before => held < asked,
        TagCompare::NotAfter => held <= asked,
        TagCompare::After => held > asked,
        TagCompare::NotBefore => held >= asked,
    }
}

/// Whether a note's value for a tag holds a filter (`valueHolds`,
/// src/tags.ts): `!=` asks for another value, so a note with none holds no
/// filter. `member`: whom the value names, by the record its name is filed
/// under, which a filter of a person is held to; a value no record holds is
/// held to the filter's name.
fn value_holds(held: &str, f: &TagFilter, member: Option<&str>) -> bool {
    if let (Some(person), Some(member), Some(_)) = (&f.person, member, &f.value) {
        return (member == person) != (f.op == Some(TagCompare::Other));
    }
    match (f.op, &f.value) {
        (None, None) => true,
        (Some(_), None) => false,
        (Some(TagCompare::Other), Some(want)) => want.to_lowercase() != held.to_lowercase(),
        (Some(op), Some(want)) => day_holds(held, op, want),
        (None, Some(want)) => want.to_lowercase() == held.to_lowercase(),
    }
}

/// A block's line keyed `key`; `value` is None when the line isn't a pair.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeyedLine {
    pub key: String,
    pub value: Option<String>,
}

fn is_fence(line: &str) -> bool {
    line.trim_end_matches([' ', '\t', '\r']) == "---"
}

/// The lines inside a leading frontmatter block (`splitFrontmatter`,
/// src/frontmatter.ts): line 1 is `---` and a later line is `---`. None
/// when the note has no block.
fn block_lines(text: &str) -> Option<Vec<&str>> {
    let mut lines = text.split('\n');
    if !is_fence(lines.next()?) {
        return None;
    }
    let mut inner = Vec::new();
    // The last piece of a split has no newline after it: a closing fence
    // there still closes, but a line that isn't one leaves no block.
    for line in lines {
        if is_fence(line) {
            return Some(inner.into_iter().map(|l: &str| l.strip_suffix('\r').unwrap_or(l)).collect());
        }
        inner.push(line);
    }
    None
}

fn indented(line: &str) -> bool {
    line.starts_with(' ') || line.starts_with('\t')
}

fn blank(line: &str) -> bool {
    line.trim().is_empty()
}

/// What may follow a quoted value: nothing, or a comment.
fn trailer_ok(rest: &str) -> bool {
    rest.trim().is_empty() || {
        let after = rest.trim_start_matches([' ', '\t']);
        after.len() < rest.len() && after.starts_with('#')
    }
}

/// A double-quoted value at the start of `s` (`\"` and `\\` its only
/// escapes), with the byte where it ends.
fn double_quoted(s: &str) -> Option<(String, usize)> {
    let mut out = String::new();
    let mut chars = s.char_indices().skip(1);
    while let Some((i, c)) = chars.next() {
        match c {
            '"' => return Some((out, i + 1)),
            '\\' => match chars.next() {
                Some((_, n @ ('"' | '\\'))) => out.push(n),
                _ => return None,
            },
            _ => out.push(c),
        }
    }
    None
}

/// A single-quoted value at the start of `s` (`''` is a quote).
fn single_quoted(s: &str) -> Option<(String, usize)> {
    let mut out = String::new();
    let mut chars = s.char_indices().skip(1).peekable();
    while let Some((i, c)) = chars.next() {
        if c != '\'' {
            out.push(c);
        } else if matches!(chars.peek(), Some((_, '\''))) {
            out.push('\'');
            chars.next();
        } else {
            return Some((out, i + 1));
        }
    }
    None
}

/// One scalar, or None (`scalarOf`, src/tags.ts).
fn scalar_of(rest: &str) -> Option<String> {
    let first = rest.chars().next()?;
    if first == '"' || first == '\'' {
        let (value, end) = if first == '"' { double_quoted(rest)? } else { single_quoted(rest)? };
        return trailer_ok(&rest[end..]).then_some(value);
    }
    if "[{|>&*!%@`".contains(first) {
        return None;
    }
    // A bare value ends at a `#` that a space or a tab comes before.
    let mut cut = rest.len();
    let bytes = rest.as_bytes();
    for (i, b) in bytes.iter().enumerate() {
        if *b == b'#' && i > 0 && (bytes[i - 1] == b' ' || bytes[i - 1] == b'\t') {
            cut = i;
            break;
        }
    }
    let bare = rest[..cut].trim_end();
    (!bare.is_empty()).then(|| bare.to_string())
}

/// A line's key and the text after its colon (`keyedLine`, src/tags.ts).
fn keyed_line(line: &str) -> Option<(String, Option<String>)> {
    let first = line.chars().next()?;
    if first.is_whitespace() || first == '#' || first == '-' {
        return None;
    }
    let bytes = line.as_bytes();
    for (i, b) in bytes.iter().enumerate() {
        if *b != b':' {
            continue;
        }
        let next = bytes.get(i + 1);
        if next.is_none() || next == Some(&b' ') || next == Some(&b'\t') {
            let key = line[..i].trim_end();
            if key.is_empty() {
                return None;
            }
            return Some((key.to_string(), scalar_of(line[i + 1..].trim())));
        }
    }
    None
}

/// The unindented `key: …` lines of a note's block, in order.
pub fn keyed_lines(text: &str) -> Vec<KeyedLine> {
    let Some(lines) = block_lines(text) else { return Vec::new() };
    let mut out = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        let Some((key, value)) = keyed_line(lines[i]) else {
            i += 1;
            continue;
        };
        // Its run: the indented lines after it, blank lines between them
        // included, up to the last indented one.
        let mut run_end = i;
        for (j, line) in lines.iter().enumerate().skip(i + 1) {
            if indented(line) && !blank(line) {
                run_end = j;
            } else if !blank(line) {
                break;
            }
        }
        out.push(KeyedLine { key, value: if run_end > i { None } else { value } });
        i = run_end + 1;
    }
    out
}

/// Whether a note's text has every tag a search asks for. A tag's line is
/// the first line keyed by its name; names and values match whatever their
/// case. `records`: the person records of its sidecar, (the name folded,
/// the member), which a filter of a person reads. An automatic tag's
/// filter is held by the document's `facts` (`facts_hold`).
pub fn matches_tags(text: &str, filters: &[TagFilter], records: &[(String, String)], facts: Option<&DocFacts>) -> bool {
    if filters.is_empty() {
        return true;
    }
    let lines = keyed_lines(text);
    filters.iter().all(|f| {
        if auto_kind_named(&f.name).is_some() {
            return facts_hold(facts, f);
        }
        let name = f.name.to_lowercase();
        match lines.iter().find(|l| l.key.to_lowercase() == name) {
            Some(KeyedLine { value: Some(v), .. }) => value_holds(v, f, filed(records, &fold_name(v))),
            _ => false,
        }
    })
}

/* ---------- The automatic tags ----------
   Every document's four, from the file list: never a line, never written.
   A file's row says when it was made and by whom (`made`, `made_by`, kept
   by the domain from its first write) and when its text last changed and
   by whom (`mtime`, `by`; a rename or a move is no change). A document is
   its markdown and its html: made when the first of them was, changed when
   the last was. `factsOf`, `factsHold` in src/tags.ts, held to
   verify-harness/tags-fixture.json with the iPhone: change all three. */

/// The four tags every document has without anybody writing them, by the
/// one name each has (`AUTO_NAMES`, src/tags.ts).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AutoKind {
    Created,
    CreatedBy,
    Edited,
    EditedBy,
}

const AUTO_NAMES: [(AutoKind, &str); 4] = [
    (AutoKind::Created, "Created"),
    (AutoKind::CreatedBy, "Created by"),
    (AutoKind::Edited, "Edited"),
    (AutoKind::EditedBy, "Edited by"),
];

/// The automatic tag a name means, in any case.
pub fn auto_kind_named(name: &str) -> Option<AutoKind> {
    let name = name.trim().to_lowercase();
    AUTO_NAMES.iter().find(|(_, n)| n.to_lowercase() == name).map(|(k, _)| *k)
}

/// When a document was made and last changed, and by whom (member ids or
/// agents'). None where nothing says: a file made before the domain kept
/// its making.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocFacts {
    pub created: Option<u64>,
    pub created_by: Option<String>,
    pub edited: Option<u64>,
    pub edited_by: Option<String>,
}

/// One file of a document, as the file list's row says.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileFacts {
    #[serde(default)]
    pub made: Option<u64>,
    #[serde(default)]
    pub made_by: Option<String>,
    #[serde(default)]
    pub mtime: Option<u64>,
    #[serde(default)]
    pub by: Option<String>,
}

/// A document's facts from its files: made by whoever made the first of
/// them, changed by whoever changed the last; of two at once, the first.
pub fn facts_of(files: &[FileFacts]) -> DocFacts {
    let mut made: Option<&FileFacts> = None;
    let mut changed: Option<&FileFacts> = None;
    for f in files {
        if f.made.is_some_and(|at| made.is_none_or(|m| at < m.made.unwrap_or(u64::MAX))) {
            made = Some(f);
        }
        if f.mtime.is_some_and(|at| changed.is_none_or(|c| at > c.mtime.unwrap_or(0))) {
            changed = Some(f);
        }
    }
    DocFacts {
        created: made.and_then(|f| f.made),
        created_by: made.and_then(|f| f.made_by.clone()),
        edited: changed.and_then(|f| f.mtime),
        edited_by: changed.and_then(|f| f.by.clone()),
    }
}

/// Whether a document's facts hold a filter of an automatic tag. Created
/// and Edited compare a time with the whole day the filter names, where
/// its asker is (`span`); Created by and Edited by are a person, held as a
/// filter of a person tag holds a line.
pub fn facts_hold(facts: Option<&DocFacts>, f: &TagFilter) -> bool {
    let (Some(kind), Some(facts)) = (auto_kind_named(&f.name), facts) else { return false };
    let at = match kind {
        AutoKind::CreatedBy | AutoKind::EditedBy => {
            let by = if kind == AutoKind::CreatedBy { &facts.created_by } else { &facts.edited_by };
            return by.as_deref().is_some_and(|by| value_holds(by, f, Some(by)));
        }
        AutoKind::Created => facts.created,
        AutoKind::Edited => facts.edited,
    };
    let Some(at) = at.map(|at| at as i64) else { return false };
    if f.value.is_none() {
        return f.op.is_none();
    }
    let Some([start, next]) = f.span else { return false };
    match f.op {
        None => at >= start && at < next,
        Some(TagCompare::Other) => at < start || at >= next,
        Some(TagCompare::Before) => at < start,
        Some(TagCompare::NotAfter) => at < next,
        Some(TagCompare::After) => at >= next,
        Some(TagCompare::NotBefore) => at >= start,
    }
}

/* ---------- People in tags ----------
   A person tag's line holds a name and nothing else, `owner: Maya Chen`:
   who it means is the note's person record for that name, the one a
   mention of them has. Somebody put in a person tag is told, as somebody
   mentioned is: the engine counts what this device pushes (unit.rs,
   `new_mentions`). `personLines`, `taggedPeople` and `newlyTagged` in
   src/tags.ts, which a browser and the worker count by: change both. */

/// The member a record files `name` (folded) under; of two, the first.
fn filed<'a>(records: &'a [(String, String)], name: &str) -> Option<&'a str> {
    records.iter().find(|(id, _)| id == name).map(|(_, member)| member.as_str())
}

/// The note's person tags that hold a name, in the list's order: (the tag,
/// as the list spells its name, the name).
pub(crate) fn person_lines(text: &str, list: &[TagDef]) -> Vec<(String, String)> {
    let lines = keyed_lines(text);
    list.iter()
        .filter(|def| def.kind.as_deref() == Some(PERSON))
        .filter_map(|def| {
            let name = def.name.to_lowercase();
            let line = lines.iter().find(|l| l.key.to_lowercase() == name)?;
            Some((def.name.clone(), line.value.clone()?))
        })
        .collect()
}

/// Whom a note's person tags name, in the list's order: (the tag, the
/// member id of the record its name is filed under). A name no record
/// holds names nobody; a document with no markdown has no tags.
pub(crate) fn tagged_people(md: Option<&str>, list: &[TagDef], records: &[(String, String)]) -> Vec<(String, String)> {
    let Some(md) = md else { return Vec::new() };
    person_lines(md, list)
        .into_iter()
        .filter_map(|(tag, name)| Some((tag, filed(records, &fold_name(&name))?.to_string())))
        .collect()
}

/// Whom a change newly puts in a person tag: each tag whose person `after`
/// names and `before` did not, with that person, in the order of `after`.
/// Taken out of one, nobody is told.
pub(crate) fn newly_tagged(before: &[(String, String)], after: &[(String, String)]) -> Vec<(String, String)> {
    after.iter().filter(|(tag, person)| !before.iter().any(|(t, p)| t == tag && p == person)).cloned().collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn fixture() -> Value {
        let at = concat!(env!("CARGO_MANIFEST_DIR"), "/../verify-harness/tags-fixture.json");
        serde_json::from_str(&std::fs::read_to_string(at).expect("the tags fixture")).expect("the tags fixture is JSON")
    }

    fn defs(v: &Value) -> Vec<TagDef> {
        serde_json::from_value(v.clone()).expect("a list of tags")
    }

    #[test]
    fn names_and_values_are_the_apps() {
        let fx = fixture();
        for case in fx["names"].as_array().unwrap() {
            let name = case["name"].as_str().unwrap();
            assert_eq!(name_problem(name, &[], None).is_none(), case["ok"].as_bool().unwrap(), "name {:?}", name);
        }
        for case in fx["values"].as_array().unwrap() {
            let value = case["value"].as_str().unwrap();
            assert_eq!(value_problem(value, &[]).is_none(), case["ok"].as_bool().unwrap(), "value {:?}", value);
        }
        // What the fixture can't hold: marks, which are no letter, and the
        // space JavaScript trims that Rust doesn't.
        assert!(name_problem("e\u{301}tape", &[], None).is_some(), "a combining mark is no letter or digit");
        assert!(value_problem("a\u{feff}", &[]).is_some());
        assert!(value_problem("a\u{85}", &[]).is_none(), "U+0085 is not a space to JavaScript");
    }

    #[test]
    fn a_tag_is_held_to_the_apps_rules() {
        for case in fixture()["defs"].as_array().unwrap() {
            let def: TagDef = serde_json::from_value(case["def"].clone()).unwrap();
            let got = tag_problem(&def, &defs(&case["list"]), case["except"].as_str());
            assert_eq!(got.as_deref(), case["problem"].as_str(), "{}", case);
        }
        let tag = |values: usize, desc: Option<String>| TagDef {
            name: "s".into(),
            values: (0..values).map(|i| format!("v{}", i)).collect(),
            desc,
            kind: None,
        };
        assert_eq!(tag_problem(&tag(VALUES_MAX, None), &[], None), None);
        assert_eq!(tag_problem(&tag(VALUES_MAX + 1, None), &[], None), Some(format!("A tag can have {} values at most.", VALUES_MAX)));
        assert_eq!(tag_problem(&tag(1, Some("状".repeat(DESC_MAX))), &[], None), None, "characters, not bytes");
        assert!(tag_problem(&tag(1, Some("x".repeat(DESC_MAX + 1))), &[], None).is_some());
        let many: Vec<TagDef> = (0..TAGS_MAX).map(|i| TagDef { name: format!("t{}", i), ..tag(1, None) }).collect();
        assert_eq!(list_problem(&many), None);
        let over = [many.clone(), vec![TagDef { name: "one more".into(), ..tag(1, None) }]].concat();
        assert_eq!(list_problem(&over), Some(format!("A workspace can have {} tags at most.", TAGS_MAX)));
    }

    #[test]
    fn a_change_is_the_apps() {
        for case in fixture()["changes"].as_array().unwrap() {
            let op = match case["def"].is_null() {
                false => TagOp::Set { at: case["at"].as_str().unwrap().into(), def: serde_json::from_value(case["def"].clone()).unwrap() },
                true => TagOp::Remove { name: case["remove"].as_str().unwrap().into() },
            };
            let got = op.apply(&defs(&case["list"]));
            assert_eq!(got, defs(&case["out"]), "{}", case);
            assert_eq!(list_problem(&got), None);
        }
    }

    #[test]
    fn changes_fold_in_order_and_one_that_would_break_the_list_is_passed_over() {
        let tag = |name: &str| TagDef { name: name.into(), values: vec!["a".into()], desc: None, kind: None };
        let full: Vec<TagDef> = (0..TAGS_MAX).map(|i| tag(&format!("t{}", i))).collect();
        let ops = [
            TagOp::Set { at: "extra".into(), def: tag("extra") },
            TagOp::Remove { name: "t0".into() },
            TagOp::Set { at: "late".into(), def: tag("late") },
        ];
        let got = folded(&full, &ops);
        assert_eq!(got.len(), TAGS_MAX);
        assert!(!got.iter().any(|d| d.name == "extra"), "no room for it");
        assert_eq!(got.last().unwrap().name, "late", "room once t0 went");
    }

    #[test]
    fn a_typed_tag_is_trimmed() {
        let typed = TagDef {
            name: " status ".into(),
            values: vec![" Todo".into(), "Done\u{feff}".into()],
            desc: Some("  \n ".into()),
            kind: None,
        };
        assert_eq!(
            cleaned(typed),
            TagDef { name: "status".into(), values: vec!["Todo".into(), "Done".into()], desc: None, kind: None }
        );
    }

    #[test]
    fn lines_answer_the_shared_cases() {
        let fx = fixture();
        for case in fx["lines"].as_array().unwrap() {
            let text = case["text"].as_str().unwrap();
            let want: Vec<KeyedLine> = case["lines"]
                .as_array()
                .unwrap()
                .iter()
                .map(|l| KeyedLine {
                    key: l["key"].as_str().unwrap().to_string(),
                    value: l["value"].as_str().map(str::to_string),
                })
                .collect();
            assert_eq!(keyed_lines(text), want, "lines of {text:?}");
        }
    }

    fn records(v: &Value) -> Vec<(String, String)> {
        v.as_array()
            .map(|list| {
                list.iter().map(|r| (r["id"].as_str().unwrap().to_string(), r["member"].as_str().unwrap().to_string())).collect()
            })
            .unwrap_or_default()
    }

    fn pairs(v: &Value) -> Vec<(String, String)> {
        v.as_object().unwrap().iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect()
    }

    #[test]
    fn matches_answer_the_shared_cases() {
        let fx = fixture();
        for case in fx["match"].as_array().unwrap() {
            let text = case["text"].as_str().unwrap();
            let filters: Vec<TagFilter> = serde_json::from_value(case["filters"].clone()).unwrap();
            let facts: Option<DocFacts> = serde_json::from_value(case["facts"].clone()).unwrap();
            assert_eq!(
                matches_tags(text, &filters, &records(&case["records"]), facts.as_ref()),
                case["matches"].as_bool().unwrap(),
                "{filters:?} in {text:?}"
            );
        }
    }

    #[test]
    fn a_documents_facts_and_their_filters_are_the_apps() {
        let fx = fixture();
        for case in fx["facts"].as_array().unwrap() {
            let files: Vec<FileFacts> = serde_json::from_value(case["files"].clone()).unwrap();
            let want: DocFacts = serde_json::from_value(case["facts"].clone()).unwrap();
            assert_eq!(facts_of(&files), want, "{case}");
        }
        for case in fx["auto"].as_array().unwrap() {
            let facts: Option<DocFacts> = serde_json::from_value(case["facts"].clone()).unwrap();
            let filter: TagFilter = serde_json::from_value(case["filter"].clone()).unwrap();
            assert_eq!(facts_hold(facts.as_ref(), &filter), case["holds"].as_bool().unwrap(), "{case}");
        }
    }

    #[test]
    fn person_tags_name_whom_the_apps_say() {
        let fx = fixture();
        for case in fx["people"].as_array().unwrap() {
            let text = case["text"].as_str().unwrap();
            let list = defs(&case["list"]);
            let lines: Vec<(String, String)> = case["lines"]
                .as_array()
                .unwrap()
                .iter()
                .map(|l| (l["tag"].as_str().unwrap().to_string(), l["name"].as_str().unwrap().to_string()))
                .collect();
            assert_eq!(person_lines(text, &list), lines, "person lines of {text:?}");
            let mut tagged = tagged_people(Some(text), &list, &records(&case["records"]));
            let mut want = pairs(&case["tagged"]);
            tagged.sort();
            want.sort();
            assert_eq!(tagged, want, "tagged in {text:?}");
        }
        for case in fx["news"].as_array().unwrap() {
            let news: Vec<(String, String)> = case["news"]
                .as_array()
                .unwrap()
                .iter()
                .map(|n| (n["tag"].as_str().unwrap().to_string(), n["person"].as_str().unwrap().to_string()))
                .collect();
            // In the order the list has its tags, as the fixture writes them.
            assert_eq!(newly_tagged(&pairs(&case["before"]), &pairs(&case["after"])), news, "{case}");
        }
    }
}
