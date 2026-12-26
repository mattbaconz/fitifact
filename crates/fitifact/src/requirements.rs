use serde::{Deserialize, Serialize};

use crate::artifact::ImageFormat;
use crate::constraints::{
    Constraint, ConstraintSet, ConstraintValue, Field, Operator, Preferences, parse_size_bytes,
    validate_and_normalize,
};
pub use crate::contract::{REQUIREMENTS_SCHEMA, RequirementsSchema};
use crate::error::{Error, ErrorCode, Result};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RequirementSourceSpan {
    pub start: usize,
    pub end: usize,
    pub text: String,
    pub constraint_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RequirementAmbiguity {
    pub start: usize,
    pub end: usize,
    pub text: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UnresolvedRequirement {
    pub start: usize,
    pub end: usize,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RequirementParse {
    pub schema: RequirementsSchema,
    pub constraints: Option<ConstraintSet>,
    pub source_spans: Vec<RequirementSourceSpan>,
    pub ambiguities: Vec<RequirementAmbiguity>,
    pub unresolved: Vec<UnresolvedRequirement>,
}

#[derive(Debug, Clone)]
struct Token {
    start: usize,
    end: usize,
    value: String,
}

/// Parse the deliberately small, deterministic consumer-image requirement language.
/// Anything outside the supported grammar is returned as unresolved text.
pub fn parse_image_requirements(text: &str) -> Result<RequirementParse> {
    let tokens = tokenize(text);
    reject_malformed_numeric_targets(text, &tokens)?;
    let mut covered = vec![false; text.len()];
    let mut constraints = Vec::new();
    let mut spans = Vec::new();
    let mut ambiguities = Vec::new();

    parse_formats(
        text,
        &tokens,
        &mut covered,
        &mut constraints,
        &mut spans,
        &mut ambiguities,
    );
    parse_dimensions(text, &tokens, &mut covered, &mut constraints, &mut spans);
    parse_sizes(text, &tokens, &mut covered, &mut constraints, &mut spans)?;

    let constraints = if constraints.is_empty() {
        None
    } else {
        Some(validate_and_normalize(ConstraintSet {
            schema: crate::contract::ConstraintsSchema,
            hard: constraints,
            preferences: Preferences::default(),
        })?)
    };
    spans.sort_by_key(|span| (span.start, span.end));
    ambiguities.sort_by_key(|span| (span.start, span.end));

    Ok(RequirementParse {
        schema: RequirementsSchema,
        constraints,
        source_spans: spans,
        ambiguities,
        unresolved: unresolved(text, &covered),
    })
}

fn reject_malformed_numeric_targets(text: &str, tokens: &[Token]) -> Result<()> {
    let word = |index: usize| tokens.get(index).map_or("", |token| token.value.as_str());
    for index in 0..tokens.len() {
        if matches!(word(index), "x" | "×") && !other_unit(text, tokens, index + 1) {
            let right = index + 1;
            let right_numeric = tokens.get(right).is_some_and(looks_numeric);
            // "200 px x 230 px" and "1200 (width) x 630 (height)" are pairs too.
            let mut left = index.checked_sub(1);
            let named = left.is_some_and(|left| side_name(word(left)).is_some());
            if named && right_numeric {
                left = left.and_then(|left| left.checked_sub(1));
            }
            if left.is_some_and(|left| pixel_word(word(left))) {
                left = left.and_then(|left| left.checked_sub(1));
            }
            let left_numeric = left.is_some_and(|left| looks_numeric(&tokens[left]));
            let dimension_context = left_numeric && right_numeric
                || left.is_some_and(|left| qualifier_before(text, tokens, left).is_some())
                || qualifier_before(text, tokens, index).is_some()
                || adjacent_dimension_word(tokens, index, left_numeric, right_numeric);
            if dimension_context && (left_numeric || right_numeric) {
                let whole = |side: usize| {
                    tokens
                        .get(side)
                        .is_some_and(|token| integer(token).is_some())
                        && !has_attached_sign_or_decimal(text, tokens, side)
                };
                if !(left.is_some_and(whole) && whole(right)) {
                    return Err(invalid_numeric(
                        "exact image dimensions must contain two positive whole integers",
                    ));
                }
            }
        }

        if matches!(word(index), "width" | "height") {
            if let Some(number) = number_after(text, tokens, index) {
                if qualifier_before(text, tokens, number).is_some() {
                    validate_dimension_number(text, tokens, number)?;
                }
            } else {
                // "height at most nope"
                let next = (index + 1..tokens.len())
                    .find(|&next| {
                        !matches!(
                            word(next),
                            "at" | "least" | "most" | "max" | "maximum" | "min" | "minimum"
                        )
                    })
                    .unwrap_or(index + 1);
                if next > index + 1 && !clause_ends(text, tokens, next - 1) {
                    return Err(invalid_numeric(
                        "image dimensions require positive whole integers",
                    ));
                }
            }
        }
        if axis_field(word(index)).is_some()
            && let Some(number) = number_before(text, tokens, index)
            && qualifier_before(text, tokens, number).is_some()
        {
            validate_dimension_number(text, tokens, number)?;
        }
    }

    for unit_index in 1..tokens.len() {
        let Some(unit) = size_unit(tokens, unit_index) else {
            continue;
        };
        let number_index = unit_index - 1;
        let number = &tokens[number_index];
        if !looks_numeric(number) {
            continue;
        }
        // "max 1,5 MiB". In "600x600,500 KB" the comma parts two rules.
        let whole = number_index.checked_sub(1).filter(|&whole| {
            looks_numeric(&tokens[whole])
                && text[tokens[whole].end..number.start] == *","
                && !(whole > 0 && matches!(word(whole - 1), "x" | "×"))
        });
        let limited = size_qualifier_before(text, tokens, whole.unwrap_or(number_index)).is_some()
            || size_qualifier_after(text, tokens, unit_index).is_some();
        if !limited {
            continue;
        }
        if whole.is_some()
            || decimal(number).is_none()
            || has_attached_sign_or_decimal(text, tokens, number_index)
        {
            return Err(invalid_numeric(
                "byte limits require one valid decimal KB/KiB/MB/MiB or whole-byte value",
            ));
        }
        parse_size_bytes(&format!("{}{unit}", number.value))?;
    }
    Ok(())
}

fn validate_dimension_number(text: &str, tokens: &[Token], number: usize) -> Result<()> {
    if other_unit(text, tokens, pixel_suffix(tokens, number)) {
        return Ok(());
    }
    if integer(&tokens[number]).is_none() || has_attached_sign_or_decimal(text, tokens, number) {
        return Err(invalid_numeric(
            "image dimensions require positive whole integers",
        ));
    }
    Ok(())
}

fn looks_numeric(token: &Token) -> bool {
    token.value.bytes().any(|byte| byte.is_ascii_digit())
}

fn adjacent_dimension_word(
    tokens: &[Token],
    separator: usize,
    left_numeric: bool,
    right_numeric: bool,
) -> bool {
    let is_dimension_word = |token: &Token| {
        axis_field(&token.value).is_some()
            || matches!(token.value.as_str(), "dimension" | "dimensions" | "image")
    };
    if left_numeric && !right_numeric {
        return separator
            .checked_sub(2)
            .and_then(|index| tokens.get(index))
            .is_some_and(is_dimension_word)
            || tokens.get(separator + 1).is_some_and(is_dimension_word);
    }
    if right_numeric && !left_numeric {
        return separator
            .checked_sub(1)
            .and_then(|index| tokens.get(index))
            .is_some_and(is_dimension_word)
            || tokens.get(separator + 2).is_some_and(is_dimension_word);
    }
    false
}

/// ".5" and "max - 12": the token is not the whole number. After any other word a dash is a bullet
/// or a separator, as in "JPG - 5 MB max".
fn has_attached_sign_or_decimal(text: &str, tokens: &[Token], index: usize) -> bool {
    let prefix = &text[..tokens[index].start];
    prefix.ends_with('.')
        || prefix.trim_end().ends_with(['+', '-'])
            && index.checked_sub(1).is_some_and(|before| {
                let word = tokens[before].value.as_str();
                limit_word(word) || matches!(word, "width" | "height" | "x" | "×")
            })
}

fn invalid_numeric(message: &str) -> Error {
    Error::new(
        ErrorCode::InputInvalid,
        format!("requirements.invalid_numeric: {message}"),
    )
}

fn parse_formats(
    text: &str,
    tokens: &[Token],
    covered: &mut [bool],
    constraints: &mut Vec<Constraint>,
    spans: &mut Vec<RequirementSourceSpan>,
    ambiguities: &mut Vec<RequirementAmbiguity>,
) {
    let named: Vec<_> = tokens
        .iter()
        .filter(|token| image_type(&token.value))
        .collect();
    let (refused, matches): (Vec<&Token>, Vec<&Token>) = named
        .iter()
        .partition(|token| is_refused(text, tokens, &named, token));
    if matches.is_empty() {
        let (Some(first), Some(last)) = (refused.first(), refused.last()) else {
            return;
        };
        for item in &refused {
            mark(covered, item.start, item.end);
        }
        let example = match first.value.as_str() {
            "jpeg" | "jpg" | "jpe" => "PNG",
            "png" => "JPG",
            _ => "JPG or PNG",
        };
        ambiguities.push(RequirementAmbiguity {
            start: first.start,
            end: last.end,
            text: text[first.start..last.end].to_string(),
            message: format!(
                "This says \"{}\" isn't accepted, but not what is. Write the formats you can send, for example: {example}.",
                &text[first.start..last.end]
            ),
        });
        return;
    }
    let mut formats: Vec<String> = matches
        .iter()
        .filter_map(|token| ImageFormat::parse_constraint(&token.value))
        .map(|format| format.as_str().to_string())
        .collect();
    formats.sort();
    formats.dedup();

    let has_explicit_alternative = is_accepted_list(text, tokens, &matches)
        || matches.windows(2).any(|pair| {
            tokens.iter().any(|token| {
                token.start >= pair[0].end
                    && token.end <= pair[1].start
                    && matches!(token.value.as_str(), "or" | "/")
            })
        });

    let mut ambiguous_pairs = Vec::new();
    for pair in matches.windows(2) {
        let connectors: Vec<_> = tokens
            .iter()
            .filter(|token| token.start >= pair[0].end && token.end <= pair[1].start)
            .filter(|token| matches!(token.value.as_str(), "or" | "/"))
            .collect();
        for conjunction in tokens
            .iter()
            .filter(|token| token.start >= pair[0].end && token.end <= pair[1].start)
            .filter(|token| token.value == "and")
        {
            mark(covered, conjunction.start, conjunction.end);
        }
        if connectors.is_empty() && formats.len() > 1 && !has_explicit_alternative {
            ambiguous_pairs.push((pair[0], pair[1]));
        }
        for connector in connectors {
            mark(covered, connector.start, connector.end);
        }
    }
    for item in &matches {
        mark(covered, item.start, item.end);
    }
    if !ambiguous_pairs.is_empty() {
        for (first, second) in ambiguous_pairs {
            let start = first.start;
            let end = second.end;
            ambiguities.push(RequirementAmbiguity {
                start,
                end,
                text: text[start..end].to_string(),
                message: format!(
                    "Fitifact can't tell whether \"{}\" means either format is accepted. Write \"or\" between the formats you can send, for example: JPG or PNG.",
                    &text[start..end]
                ),
            });
        }
        return;
    }

    constraints.push(Constraint {
        id: "image-format".into(),
        field: Field::ImageFormat,
        op: Operator::In,
        value: ConstraintValue::List(formats),
    });
    for item in matches {
        spans.push(source_span(text, item.start, item.end, &["image-format"]));
    }
}

/// "WebP is not supported", "We don't accept GIF or BMP", "Unsupported format: TIFF": the types are
/// named to refuse them. "Not a valid JPG" and "Unsupported file: use JPG" still ask for one.
fn is_refused(text: &str, tokens: &[Token], named: &[&Token], format: &Token) -> bool {
    // A refusal holds for the whole list it is said about.
    let listed = |left: &Token, right: &Token| {
        !text[left.end..right.start].contains(['!', '?', ';', '\n'])
            && tokens
                .iter()
                .filter(|token| token.start >= left.end && token.end <= right.start)
                .all(|token| matches!(token.value.as_str(), "and" | "or" | "/"))
    };
    let Some(position) = named.iter().position(|token| token.start == format.start) else {
        return false;
    };
    let mut first = position;
    while first > 0 && listed(named[first - 1], named[first]) {
        first -= 1;
    }
    let mut last = position;
    while last + 1 < named.len() && listed(named[last], named[last + 1]) {
        last += 1;
    }
    named[first..=last]
        .iter()
        .filter_map(|token| tokens.iter().position(|other| other.start == token.start))
        .any(|index| refuses_type(text, tokens, index))
}

fn refuses_type(text: &str, tokens: &[Token], format: usize) -> bool {
    let said = |words: &[&str]| {
        clause_before(text, tokens, format)
            .any(|index| words.contains(&tokens[index].value.as_str()))
    };
    // "Files other than JPG will be rejected" takes what it names.
    if said(&["other"]) && said(&["than"]) {
        return false;
    }
    let refused = refused_after(text, tokens, format)
        || forbidden_before(text, tokens, format)
        || clause_before(text, tokens, format)
            .any(|index| refusal(&tokens[index].value) && !asks_between(tokens, index, format));
    if said(&["except"]) {
        return !refused && !said(&["no", "nothing", "not"]);
    }
    refused
}

fn refusal(word: &str) -> bool {
    matches!(
        word,
        "unsupported" | "invalid" | "rejected" | "disallowed" | "prohibited" | "forbidden"
    )
}

/// "not", or the "t" of "can't".
fn negates(tokens: &[Token], index: usize) -> bool {
    match tokens[index].value.as_str() {
        "not" | "cannot" | "never" => true,
        "t" => index.checked_sub(1).is_some_and(|before| {
            matches!(
                tokens[before].value.as_str(),
                "can" | "don" | "doesn" | "isn" | "aren" | "won" | "shouldn" | "mustn" | "couldn"
            )
        }),
        _ => false,
    }
}

/// The tokens before `index` in its clause, nearest first.
fn clause_before(text: &str, tokens: &[Token], index: usize) -> impl Iterator<Item = usize> {
    (0..index)
        .rev()
        .take_while(|&before| !parted(text, tokens, before))
}

/// Whether a clause ends right after the token at `index`. The full stop of ".jpg" ends none.
fn parted(text: &str, tokens: &[Token], index: usize) -> bool {
    let between = &text[tokens[index].end..tokens[index + 1].start];
    between.contains([',', ';', '!', '?', '\n', '(', ')']) || between.contains(". ")
}

/// "Invalid file: use a JPG" asks for what it names.
fn asks_between(tokens: &[Token], index: usize, named: usize) -> bool {
    tokens.get(index + 2..named).is_some_and(|between| {
        between.iter().any(|token| {
            matches!(
                token.value.as_str(),
                "only" | "please" | "use" | "valid" | "try"
            )
        })
    })
}

/// "... is not supported", "... will be rejected", "... can't be uploaded", said after `last`.
fn refused_after(text: &str, tokens: &[Token], last: usize) -> bool {
    let word = |index: usize| tokens.get(index).map_or("", |token| token.value.as_str());
    // "or they will be rejected" is about everything else.
    let turns = |index: usize| match word(index) {
        "but" | "while" | "unless" | "otherwise" => true,
        "or" | "and" => matches!(
            word(index + 1),
            "they" | "it" | "your" | "you" | "we" | "the" | "this"
        ),
        _ => false,
    };
    (last + 1..tokens.len())
        .take_while(|&index| !parted(text, tokens, index - 1) && !turns(index))
        .any(|index| {
            refusal(word(index))
                || matches!(word(index), "refused" | "blocked" | "declined" | "ignored")
                || negates(tokens, index)
                    && (index + 1..=index + 4).any(|next| {
                        matches!(
                            word(next),
                            "allowed"
                                | "supported"
                                | "accepted"
                                | "permitted"
                                | "valid"
                                | "uploaded"
                                | "upload"
                                | "work"
                        )
                    })
        })
}

/// "We don't accept ...", "do not upload ...", "no files ...", said before `first`.
fn forbidden_before(text: &str, tokens: &[Token], first: usize) -> bool {
    let word = |index: usize| tokens.get(index).map_or("", |token| token.value.as_str());
    clause_before(text, tokens, first).any(|index| {
        let verb = || {
            (index + 1..first.min(index + 3)).any(|next| {
                matches!(
                    word(next),
                    "support" | "accept" | "allow" | "upload" | "use" | "send" | "be"
                )
            })
        };
        let nouns = || {
            (index + 1..first).all(|next| {
                matches!(
                    word(next),
                    "file" | "files" | "image" | "images" | "photo" | "photos" | "pictures"
                )
            })
        };
        !asks_between(tokens, index, first)
            && (word(index) == "no" && nouns() || negates(tokens, index) && verb())
    })
}

/// "Accepted file types: JPG, PNG" or "Allowed types: png gif jpg": the formats sit in one plain
/// list, with a comma or an acceptance word to show it is a list of choices. A sentence that
/// refuses something ("PNG, WebP not supported") never counts.
fn is_accepted_list(text: &str, tokens: &[Token], formats: &[&Token]) -> bool {
    let (Some(first), Some(last)) = (formats.first(), formats.last()) else {
        return false;
    };
    let plain_list = formats.windows(2).all(|pair| {
        !text[pair[0].end..pair[1].start].contains(['!', '?', ';', '\n'])
            && tokens
                .iter()
                .filter(|token| token.start >= pair[0].end && token.end <= pair[1].start)
                .all(|token| {
                    matches!(token.value.as_str(), "and" | "or" | "/")
                        || other_file_type(&token.value)
                })
    });
    if !plain_list {
        return false;
    }
    // A full stop inside ".jpg" or "2.5 MB" does not end a sentence; one before a space does.
    let ends_sentence = |index: usize, character: char| {
        matches!(character, '!' | '?' | ';' | '\n')
            || character == '.'
                && text[index + 1..]
                    .chars()
                    .next()
                    .is_none_or(char::is_whitespace)
    };
    let start = text[..first.start]
        .char_indices()
        .rev()
        .find(|&(index, character)| ends_sentence(index, character))
        .map_or(0, |(index, _)| index);
    let end = text[last.end..]
        .char_indices()
        .find(|&(index, character)| ends_sentence(last.end + index, character))
        .map_or(text.len(), |(index, _)| last.end + index);
    let sentence = || {
        (0..tokens.len()).filter(|&index| tokens[index].start >= start && tokens[index].end <= end)
    };
    let refuses = sentence().any(|index| match tokens[index].value.as_str() {
        "not" | "no" | "t" | "cannot" | "never" => !limits_a_number(tokens, index),
        "except" | "without" | "invalid" | "unsupported" | "rejected" | "disallowed"
        | "prohibited" | "forbidden" => true,
        _ => false,
    });
    let accepts = sentence().any(|index| {
        matches!(
            tokens[index].value.as_str(),
            "accept" | "accepts" | "accepted" | "allowed" | "supported" | "types" | "formats"
        )
    });
    let commas = || {
        formats
            .windows(2)
            .any(|pair| text[pair[0].end..pair[1].start].contains(','))
    };
    !refuses && (accepts || commas())
}

/// The "not" of "JPG, PNG, not larger than 5 MB" belongs to the size. It refuses no type.
fn limits_a_number(tokens: &[Token], negation: usize) -> bool {
    let word = |index: usize| tokens.get(index).map_or("", |token| token.value.as_str());
    let next = negation + 1 + usize::from(word(negation + 1) == "be");
    matches!(
        word(next),
        "more"
            | "larger"
            | "bigger"
            | "greater"
            | "higher"
            | "less"
            | "smaller"
            | "lower"
            | "exceed"
            | "under"
            | "below"
            | "over"
            | "above"
    )
}

fn image_type(word: &str) -> bool {
    matches!(
        word,
        "jpeg" | "jpg" | "jpe" | "png" | "webp" | "gif" | "tiff" | "tif" | "bmp"
    )
}

/// File types that often share a list with images. They stay unresolved text.
fn other_file_type(word: &str) -> bool {
    matches!(
        word,
        "pdf" | "heic" | "heif" | "svg" | "avif" | "doc" | "docx"
    )
}

/// One phrase about pixels: the limits it sets, and the first and last tokens that say so.
struct PixelRule {
    limits: Vec<(Field, Operator, u64)>,
    first: usize,
    last: usize,
}

fn parse_dimensions(
    text: &str,
    tokens: &[Token],
    covered: &mut [bool],
    constraints: &mut Vec<Constraint>,
    spans: &mut Vec<RequirementSourceSpan>,
) {
    let mut add = |rule: PixelRule, covered: &mut [bool]| {
        let start = tokens[rule.first].start;
        let end = tokens[rule.last].end;
        if overlaps(covered, start, end) {
            return false;
        }
        let mut ids = Vec::new();
        for (field, op, value) in rule.limits {
            let base = if field == Field::ImageWidth {
                "image-width"
            } else {
                "image-height"
            };
            let earlier = constraints
                .iter()
                .filter(|constraint| constraint.field == field);
            let id = unique_id(base, earlier.count());
            constraints.push(numeric_constraint(&id, field, op, value));
            ids.push(id);
        }
        mark(covered, start, end);
        let ids: Vec<_> = ids.iter().map(String::as_str).collect();
        spans.push(source_span(text, start, end, &ids));
        true
    };

    for rule in pair_rules(text, tokens) {
        add(rule, covered);
    }
    // "max width 1920px, height 1080px": the limit also holds for the side named next.
    let mut carried = None;
    for index in 0..tokens.len() {
        let taken = |token: usize| overlaps(covered, tokens[token].start, tokens[token].end);
        if taken(index) {
            continue;
        }
        let Some(side) = side_at(text, tokens, index) else {
            continue;
        };
        let Some((rule, op)) = side_rule(text, tokens, &side, carried, taken) else {
            continue;
        };
        let mut last = rule.last;
        if !add(rule, covered) {
            continue;
        }
        while let Some(rule) = another_limit(text, tokens, &side, last) {
            last = rule.last;
            if !add(rule, covered) {
                break;
            }
        }
        carried = op.map(|op| (op, last));
    }
}

/// "600x600", "600 px × 600 px", "600 by 600" or "600 (width) x 400 (height)".
struct PixelPair {
    width: u64,
    height: u64,
    first: usize,
    last: usize,
    in_pixels: bool,
}

fn pixel_pair(text: &str, tokens: &[Token], first: usize) -> Option<PixelPair> {
    let word = |index: usize| tokens.get(index).map_or("", |token| token.value.as_str());
    let one = integer(&tokens[first])?;
    let mut last = pixel_suffix(tokens, first);
    let mut in_pixels = last > first;
    let named = side_name(word(last + 1));
    last += usize::from(named.is_some());
    if !matches!(word(last + 1), "x" | "×" | "by") {
        return None;
    }
    let second = last + 2;
    let other = integer(tokens.get(second)?)?;
    last = pixel_suffix(tokens, second);
    in_pixels |= last > second;
    if other_unit(text, tokens, last) {
        return None;
    }
    last += usize::from(named.is_some() && side_name(word(last + 1)).is_some());
    // "Height x width: 230 x 200 px"
    let heading = first.checked_sub(3).is_some_and(|start| {
        side_name(word(start)) == Some(Field::ImageHeight)
            && matches!(word(start + 1), "x" | "×")
            && side_name(word(start + 2)) == Some(Field::ImageWidth)
    });
    let (width, height) = if heading || named == Some(Field::ImageHeight) {
        (other, one)
    } else {
        (one, other)
    };
    Some(PixelPair {
        width,
        height,
        first,
        last,
        in_pixels,
    })
}

fn pair_rules(text: &str, tokens: &[Token]) -> Vec<PixelRule> {
    let pairs: Vec<_> = (0..tokens.len())
        .filter_map(|first| pixel_pair(text, tokens, first))
        .collect();
    let mut limited = Vec::new();
    let mut plain = Vec::new();
    for (position, pair) in pairs.iter().enumerate() {
        let both = |op: Operator| {
            [
                (Field::ImageWidth, op, pair.width),
                (Field::ImageHeight, op, pair.height),
            ]
        };
        if let Some(high) = pairs.get(position + 1)
            && let Some(first) = range_start(text, tokens, pair.first, pair.last, high.first)
            && pair.width <= high.width
            && pair.height <= high.height
        {
            limited.push(PixelRule {
                limits: vec![
                    (Field::ImageWidth, Operator::Gte, pair.width),
                    (Field::ImageWidth, Operator::Lte, high.width),
                    (Field::ImageHeight, Operator::Gte, pair.height),
                    (Field::ImageHeight, Operator::Lte, high.height),
                ],
                first,
                last: high.last,
            });
        } else if let Some((op, first)) = qualifier_before(text, tokens, pair.first) {
            limited.push(PixelRule {
                limits: both(op).to_vec(),
                first,
                last: pair.last,
            });
        } else if let Some((op, last)) = bound_after(text, tokens, pair.last) {
            limited.push(PixelRule {
                limits: both(op).to_vec(),
                first: pair.first,
                last,
            });
        } else if !open_comparison(text, tokens, pair.first)
            && (pair.in_pixels || clearly_pixels(&[pair.width, pair.height]))
        {
            plain.push(PixelRule {
                limits: both(Operator::Eq).to_vec(),
                first: pair.first,
                last: pair.last,
            });
        }
    }
    // "Your photo is 4032x3024, the maximum is 2000x2000": next to a limit, a plain size is not one.
    if limited.is_empty() { plain } else { limited }
}

/// Without "px", "4x6" and "35x45" are prints and "16x9" is a shape. Icons are 16x16 or 32x32.
fn clearly_pixels(sides: &[u64]) -> bool {
    sides.iter().any(|&side| side >= 100) || sides.iter().all(|&side| side >= 16 && side % 8 == 0)
}

/// "width", "high" or "width and height": the sides a phrase is about.
struct Side {
    fields: Vec<Field>,
    first: usize,
    last: usize,
}

fn side_at(text: &str, tokens: &[Token], index: usize) -> Option<Side> {
    let word = |index: usize| tokens.get(index).map_or("", |token| token.value.as_str());
    let field = axis_field(word(index))?;
    // "3 high quality photos", "high-resolution"
    if word(index) == "high"
        && matches!(
            word(index + 1),
            "quality" | "resolution" | "res" | "definition" | "def" | "contrast"
        )
    {
        return None;
    }
    let mut side = Side {
        fields: vec![field],
        first: index,
        last: index,
    };
    let other = index + 1 + usize::from(matches!(word(index + 1), "and" | "/"));
    let joined = other > index + 1
        || tokens
            .get(other)
            .is_some_and(|token| text[tokens[index].end..token.start].contains('&'));
    if joined
        && matches!(
            (word(index), word(other)),
            ("width", "height") | ("height", "width")
        )
    {
        side.fields.extend(axis_field(word(other)));
        side.last = other;
    }
    Some(side)
}

/// The rule around a word such as "width": "at most 1080 high", "width: 200px", "width must be at
/// least 640", "600 to 1200 pixels wide". With it, a limit the next side may share.
fn side_rule(
    text: &str,
    tokens: &[Token],
    side: &Side,
    carried: Option<(Operator, usize)>,
    taken: impl Fn(usize) -> bool,
) -> Option<(PixelRule, Option<Operator>)> {
    let before = number_before(text, tokens, side.first).filter(|&number| !taken(number));
    let after = matches!(tokens[side.last].value.as_str(), "width" | "height")
        .then(|| number_after(text, tokens, side.last))
        .flatten();
    let on_sides = |limits: &[(Operator, u64)], first: usize, last: usize| PixelRule {
        limits: side
            .fields
            .iter()
            .flat_map(|&field| limits.iter().map(move |&(op, value)| (field, op, value)))
            .collect(),
        first,
        last,
    };
    [before, after].into_iter().flatten().find_map(|number| {
        let value = integer(&tokens[number])?;
        let unit = pixel_suffix(tokens, number);
        if other_unit(text, tokens, unit) {
            return None;
        }
        let follows = number > side.last;
        let range = if follows {
            pixel_range(text, tokens, number)
        } else {
            (number.saturating_sub(3)..number)
                .find_map(|low| pixel_range(text, tokens, low).filter(|range| range.last == unit))
        };
        if let Some(range) = range {
            let first = range.first.min(side.first);
            let last = range.last.max(side.last);
            return Some((on_sides(&range.limits, first, last), None));
        }
        let (first, last) = if follows {
            (side.first, unit)
        } else {
            (number, side.last)
        };
        if let Some((op, start)) = qualifier_before(text, tokens, number) {
            return Some((on_sides(&[(op, value)], first.min(start), last), Some(op)));
        }
        if let Some((op, last)) = bound_after(text, tokens, last) {
            return Some((on_sides(&[(op, value)], first, last), None));
        }
        let plain = (unit > number || clearly_pixels(&[value]))
            && if follows {
                tokens[side.last + 1..number]
                    .iter()
                    .all(|token| filler(&token.value))
            } else {
                !open_comparison(text, tokens, number)
            };
        let shared = carried.filter(|&(_, last)| {
            first == last + 1
                || first == last + 2
                    && matches!(
                        tokens[last + 1].value.as_str(),
                        "and" | "x" | "×" | "by" | "/"
                    )
        });
        let op = shared.map_or(Operator::Eq, |(op, _)| op);
        plain.then(|| (on_sides(&[(op, value)], first, last), None))
    })
}

/// "width at least 200 px and at most 400 px": one more limit on the side just named.
fn another_limit(text: &str, tokens: &[Token], side: &Side, last: usize) -> Option<PixelRule> {
    let word = |index: usize| tokens.get(index).map_or("", |token| token.value.as_str());
    let first = last + 1 + usize::from(word(last + 1) == "and");
    if !limit_word(word(first))
        || text[tokens[last].end..tokens[first].start].contains(['.', ';', '!', '?', '\n'])
    {
        return None;
    }
    let number = number_after(text, tokens, first)?;
    let value = integer(&tokens[number])?;
    let (op, start) = qualifier_before(text, tokens, number)?;
    let unit = pixel_suffix(tokens, number);
    let names_side = |index: usize| axis_field(word(index)).is_some();
    let own = start >= first && !(first..number).any(names_side) && !names_side(unit + 1);
    // "width at least 200 px, max 5 files"
    let ends = tokens
        .get(unit + 1)
        .is_none_or(|_| clause_ends(text, tokens, unit));
    (own && !other_unit(text, tokens, unit) && (unit > number || ends)).then(|| PixelRule {
        limits: side
            .fields
            .iter()
            .map(|&field| (field, op, value))
            .collect(),
        first,
        last: unit,
    })
}

struct PixelRange {
    limits: [(Operator, u64); 2],
    first: usize,
    last: usize,
}

/// "600 to 1200 px", "600-1200px" or "between 600 and 1200 pixels", from its low number.
fn pixel_range(text: &str, tokens: &[Token], low: usize) -> Option<PixelRange> {
    let least = integer(&tokens[low])?;
    let low_end = pixel_suffix(tokens, low);
    let high = (low_end + 1..tokens.len().min(low_end + 3))
        .find(|&index| integer(&tokens[index]).is_some())?;
    let most = integer(&tokens[high])?;
    let first = range_start(text, tokens, low, low_end, high)?;
    let last = pixel_suffix(tokens, high);
    (least <= most && !other_unit(text, tokens, last)).then_some(PixelRange {
        limits: [(Operator::Gte, least), (Operator::Lte, most)],
        first,
        last,
    })
}

/// The first token of a range whose low number spans `low..=low_end`, when "to", a dash, or "and"
/// after "between" joins it to `high`.
fn range_start(
    text: &str,
    tokens: &[Token],
    low: usize,
    low_end: usize,
    high: usize,
) -> Option<usize> {
    let lead = low
        .checked_sub(1)
        .filter(|&index| matches!(tokens[index].value.as_str(), "between" | "from"));
    let joined = match high - low_end {
        1 => text[tokens[low_end].end..tokens[high].start].contains(['-', '\u{2013}']),
        2 => match tokens[low_end + 1].value.as_str() {
            "to" => true,
            "and" => lead.is_some(),
            _ => false,
        },
        _ => false,
    };
    joined.then_some(lead.unwrap_or(low))
}

/// "1080 high", "600 px wide" and "2000 px in width": the number before a side.
fn number_before(text: &str, tokens: &[Token], side: usize) -> Option<usize> {
    let mut index = side.checked_sub(1)?;
    if tokens[index].value == "in" {
        index = index.checked_sub(1)?;
    }
    if pixel_word(&tokens[index].value) {
        index = index.checked_sub(1)?;
    }
    let between = &text[tokens[index].end..tokens[side].start];
    (looks_numeric(&tokens[index]) && !between.contains([',', ';', ':', '.', '!', '?', '\n']))
        .then_some(index)
}

/// "width: 200", "width must be at least 640" and "width of 600": the number a side leads to.
fn number_after(text: &str, tokens: &[Token], side: usize) -> Option<usize> {
    for index in side + 1..tokens.len() {
        if clause_ends(text, tokens, index - 1) {
            return None;
        }
        if looks_numeric(&tokens[index]) {
            return Some(index);
        }
        let word = tokens[index].value.as_str();
        if !filler(word) && !limit_word(word) {
            return None;
        }
    }
    None
}

/// "2000x2000 max", "1920 px (minimum)" and "600x600 or larger": the limit said after a number that
/// ends at `last`. In "600x600 px max 5 MB" it belongs to the next number.
fn bound_after(text: &str, tokens: &[Token], last: usize) -> Option<(Operator, usize)> {
    if let Some(bound) = or_bound_after(tokens, last + 1) {
        return Some(bound);
    }
    let word = tokens.get(last + 1)?;
    let op = match word.value.as_str() {
        "max" | "maximum" => Operator::Lte,
        "min" | "minimum" => Operator::Gte,
        _ => return None,
    };
    let attached = matches!(text[tokens[last].end..word.start].trim(), "" | "(");
    let ends = tokens.get(last + 2).is_none_or(|next| {
        matches!(next.value.as_str(), "and" | "or")
            || !text[word.end..next.start].trim().is_empty()
            || text[word.end..next.start].contains('\n')
    });
    (attached && ends).then_some((op, last + 1))
}

/// "35 x 45 mm" is a print, "300 dpi" a density and "2 x 5 MB" two files: what the number that ends
/// at `last` counts is not pixels.
fn other_unit(text: &str, tokens: &[Token], last: usize) -> bool {
    tokens
        .get(last)
        .is_some_and(|token| text[token.end..].starts_with('%'))
        || last + 1 < tokens.len()
            && (size_unit(tokens, last + 1).is_some()
                || matches!(
                    tokens[last + 1].value.as_str(),
                    "mm" | "cm" | "inch" | "inches" | "dpi" | "ppi"
                ))
}

fn parse_sizes(
    text: &str,
    tokens: &[Token],
    covered: &mut [bool],
    constraints: &mut Vec<Constraint>,
    spans: &mut Vec<RequirementSourceSpan>,
) -> Result<()> {
    let mut ordinal = 0_usize;
    for unit_index in 1..tokens.len() {
        let Some(unit) = size_unit(tokens, unit_index) else {
            continue;
        };
        let number_index = unit_index - 1;
        if decimal(&tokens[number_index]).is_none() {
            continue;
        }
        let amount = |number: usize, unit: &str| {
            parse_size_bytes(&format!("{}{unit}", tokens[number].value))
        };
        // A low number already claimed by another rule ("1200x630 – 2 MB max") is not a range.
        if let Some((low_index, low_unit, start_index)) =
            size_range_start(text, tokens, number_index).filter(|&(_, _, start_index)| {
                !overlaps(covered, tokens[start_index].start, tokens[unit_index].end)
            })
        {
            let start = tokens[start_index].start;
            let end = tokens[unit_index].end;
            let low = amount(low_index, low_unit.unwrap_or(unit))?;
            let high = amount(number_index, unit)?;
            let min_id = unique_id("min-bytes", ordinal);
            let max_id = unique_id("max-bytes", ordinal);
            constraints.push(numeric_constraint(
                &min_id,
                Field::FileBytes,
                Operator::Gte,
                low,
            ));
            constraints.push(numeric_constraint(
                &max_id,
                Field::FileBytes,
                Operator::Lte,
                high,
            ));
            mark(covered, start, end);
            spans.push(source_span(text, start, end, &[&min_id, &max_id]));
            ordinal += 1;
            continue;
        }
        // A qualifier another phrase already claimed ("20 KB minimum, 50 KB maximum", "up to 5 MB
        // max 800x400") is not this number's too.
        let unclaimed = |&(_, index): &(Operator, usize)| {
            !overlaps(covered, tokens[index].start, tokens[index].end)
        };
        let prefix = size_qualifier_before(text, tokens, number_index).filter(unclaimed);
        let suffix = size_qualifier_after(text, tokens, unit_index).filter(unclaimed);
        let (op, start_index) = match (prefix, suffix) {
            (Some(qualifier), _) => qualifier,
            (None, Some((op, _))) => (op, number_index),
            (None, None) => continue,
        };
        let end_index = suffix.map_or(unit_index, |(_, index)| index);
        let start = tokens[start_index].start;
        let end = tokens[end_index].end;
        if overlaps(covered, start, end) {
            continue;
        }
        let value = amount(number_index, unit)?;
        let base = if op == Operator::Gte {
            "min-bytes"
        } else {
            "max-bytes"
        };
        let id = unique_id(base, ordinal);
        constraints.push(numeric_constraint(&id, Field::FileBytes, op, value));
        mark(covered, start, end);
        spans.push(source_span(text, start, end, &[&id]));
        ordinal += 1;
    }
    Ok(())
}

/// The unit written at `index`, as `parse_size_bytes` takes it.
fn size_unit(tokens: &[Token], index: usize) -> Option<&'static str> {
    match tokens[index].value.as_str() {
        "kb" | "kilobyte" | "kilobytes" => Some("kb"),
        "kib" => Some("kib"),
        "mb" | "megabyte" | "megabytes" => Some("mb"),
        "mib" => Some("mib"),
        "byte" | "bytes" => Some(""),
        // "Max size of 800K" on upload forms. Without a word for size it may count anything, and 4K
        // and 8K are resolutions.
        letter @ ("k" | "m") => {
            let number = index.checked_sub(1)?;
            let amount: f64 = decimal(&tokens[number])?.parse().ok()?;
            let attached = tokens[number].end == tokens[index].start;
            let about_size = tokens[number.saturating_sub(5)..number]
                .iter()
                .any(|token| matches!(token.value.as_str(), "size" | "filesize"));
            (attached && about_size && (letter == "m" || amount >= 10.0))
                .then_some(if letter == "k" { "kb" } else { "mb" })
        }
        _ => None,
    }
}

/// "20-50 KB", "20 KB to 50 KB", "between 20 and 50 KB": the low number, its own unit when
/// written, and the first token of the phrase that ends at `high`.
fn size_range_start(
    text: &str,
    tokens: &[Token],
    high: usize,
) -> Option<(usize, Option<&'static str>, usize)> {
    let mut low_end = high.checked_sub(1)?;
    if matches!(tokens[low_end].value.as_str(), "to" | "and") {
        low_end = low_end.checked_sub(1)?;
    }
    let low_unit = size_unit(tokens, low_end);
    let low = low_end.checked_sub(usize::from(low_unit.is_some()))?;
    decimal(&tokens[low])?;
    let start = range_start(text, tokens, low, low_end, high)?;
    Some((low, low_unit, start))
}

/// "5 MB max", "5 MB or less", "5 MB file size limit", "5 MB per file": the qualifier after a size
/// and its last token.
fn size_qualifier_after(text: &str, tokens: &[Token], unit: usize) -> Option<(Operator, usize)> {
    let word = |index: usize| tokens.get(index).map_or("", |token| token.value.as_str());
    let each = match (word(unit + 1), word(unit + 2)) {
        ("each", _) => Some((Operator::Lte, unit + 1)),
        ("per" | "/", "file" | "image" | "photo" | "picture" | "upload") => {
            Some((Operator::Lte, unit + 2))
        }
        _ => None,
    };
    limit_after(text, tokens, unit).or(each)
}

/// "max", "minimum" or "or less" after a size, past words such as "file size".
fn limit_after(text: &str, tokens: &[Token], unit: usize) -> Option<(Operator, usize)> {
    let mut next = unit + 1;
    while matches!(
        tokens.get(next)?.value.as_str(),
        "each" | "per" | "/" | "file" | "image" | "photo" | "picture" | "upload" | "size"
    ) {
        next += 1;
    }
    // "The file is too big (4.2 MB). Max filesize: 2 MB."
    let between = &text[tokens[unit].end..tokens[next].start];
    if between.contains(requirement_clause_separator)
        || between.contains('\n')
        || between.contains(". ")
    {
        return None;
    }
    match tokens[next].value.as_str() {
        "max" | "maximum" | "limit" => Some((Operator::Lte, next)),
        "min" | "minimum" => Some((Operator::Gte, next)),
        _ => or_bound_after(tokens, next),
    }
}

/// "or less", "or smaller", "or larger" starting at `index`, with its last token.
fn or_bound_after(tokens: &[Token], index: usize) -> Option<(Operator, usize)> {
    if tokens.get(index)?.value != "or" {
        return None;
    }
    match tokens.get(index + 1)?.value.as_str() {
        "less" | "smaller" | "lower" | "under" | "below" => Some((Operator::Lte, index + 1)),
        "more" | "larger" | "bigger" | "greater" | "higher" | "above" => {
            Some((Operator::Gte, index + 1))
        }
        _ => None,
    }
}

/// "less than", "up to", "must not exceed", "no larger than" and similar, ending right before
/// `number`. What a sentence refuses turns around: "files over 5 MB are rejected" allows up to 5 MB.
/// "Your file is smaller than 20 KB" and a plain "larger than" may ask or complain, so they set no
/// limit.
fn comparison_before(text: &str, tokens: &[Token], number: usize) -> Option<(Operator, usize)> {
    let word = |back: usize| {
        number
            .checked_sub(back)
            .map_or("", |index| tokens[index].value.as_str())
    };
    // "less than or equal to 5 MB"
    let skip = if (word(3), word(2), word(1)) == ("or", "equal", "to") {
        3
    } else {
        0
    };
    // How far back the comparing word is, and whether it asks for less.
    let (back, less) = match word(skip + 1) {
        "than" => match word(skip + 2) {
            "less" | "smaller" | "lower" => (skip + 2, true),
            "more" | "larger" | "bigger" | "greater" | "higher" => (skip + 2, false),
            _ => return None,
        },
        "to" if matches!(word(2), "up" | "limited") => return Some((Operator::Lte, number - 2)),
        "upto" | "within" => return Some((Operator::Lte, number - 1)),
        "below" | "under" | "<" => (skip + 1, true),
        "above" | "over" | ">" | "exceed" | "exceeds" | "exceeding" => (skip + 1, false),
        _ => return None,
    };
    let first = number - back;
    let limit = |less: bool| if less { Operator::Lte } else { Operator::Gte };
    // "no larger than", "must never be larger than", "can't exceed". The "no" in "Animation: no,
    // under 5 MB" answers something else.
    let negation = back + 1 + usize::from(word(back + 1) == "be");
    if matches!(word(negation), "not" | "never" | "cannot" | "t")
        || word(negation) == "no" && word(skip + 1) == "than"
    {
        return Some((limit(!less), number - negation));
    }
    if matches!(word(back), "exceeds" | "exceeding") {
        return Some((Operator::Lte, first));
    }
    if is_asked(text, tokens, first) {
        return Some((limit(less), first));
    }
    if refused_after(text, tokens, number) || forbidden_before(text, tokens, first) {
        return Some((limit(!less), first));
    }
    let states = matches!(word(back + 1), "is" | "are" | "was" | "were")
        || clause_before(text, tokens, first)
            .any(|index| refusal(&tokens[index].value) && !asks_between(tokens, index, first));
    (less && !states).then_some((Operator::Lte, first))
}

/// "must be larger than", "needs to be under", "make sure your file is smaller than": the comparison
/// that starts at `first` is a rule, taken at its word.
fn is_asked(text: &str, tokens: &[Token], first: usize) -> bool {
    let word = |back: usize| {
        first
            .checked_sub(back)
            .map_or("", |index| tokens[index].value.as_str())
    };
    match word(1) {
        "be" => matches!(word(2), "must" | "should" | "shall" | "to"),
        "is" | "are" => clause_before(text, tokens, first)
            .map(|index| tokens[index].value.as_str())
            .take_while(|word| !matches!(*word, "if" | "whether" | "when"))
            .any(|word| matches!(word, "sure" | "ensure" | "check" | "verify" | "confirm")),
        _ => false,
    }
}

/// The limit said before the number or side at `index`, with its first token: "at most", "exactly",
/// "maximum allowed image size is".
fn qualifier_before(text: &str, tokens: &[Token], index: usize) -> Option<(Operator, usize)> {
    let lead = lead_word(text, tokens, index)?;
    if let Some(comparison) = comparison_before(text, tokens, lead + 1) {
        return Some(comparison);
    }
    match tokens[lead].value.as_str() {
        "min" | "minimum" | ">=" => Some((Operator::Gte, lead)),
        "max" | "maximum" | "limit" | "<=" => Some((Operator::Lte, lead)),
        "exact" | "exactly" | "=" => Some((Operator::Eq, lead)),
        "least" if lead > 0 && tokens[lead - 1].value == "at" => Some((Operator::Gte, lead - 1)),
        "most" if lead > 0 && tokens[lead - 1].value == "at" => Some((Operator::Lte, lead - 1)),
        _ if counts(&tokens[lead]) => None,
        // "Minimum acceptable dimensions are 600 x 600": any words may stand between, but no number.
        _ => (0..lead)
            .rev()
            .take_while(|&before| {
                !counts(&tokens[before])
                    && !clause_ends(text, tokens, before)
                    && !text[tokens[before].end..tokens[before + 1].start].contains('\n')
            })
            .find_map(|before| match tokens[before].value.as_str() {
                "min" | "minimum" => Some((Operator::Gte, before)),
                "max" | "maximum" => Some((Operator::Lte, before)),
                _ => None,
            }),
    }
}

/// "larger than 600x600" is a floor in a rule and a ceiling in a rejection, so it is neither. It
/// asks for no exact size either.
fn open_comparison(text: &str, tokens: &[Token], index: usize) -> bool {
    lead_word(text, tokens, index).is_some_and(|lead| {
        matches!(
            tokens[lead].value.as_str(),
            "than" | "exceed" | "over" | "above" | ">" | "under" | "below" | "<"
        )
    })
}

/// The nearest word before `index` in its clause that says something: "maximum" in "maximum allowed
/// image size is 2000x2000".
fn lead_word(text: &str, tokens: &[Token], index: usize) -> Option<usize> {
    let mut cursor = index;
    loop {
        let before = cursor.checked_sub(1)?;
        if clause_ends(text, tokens, before) {
            return None;
        }
        cursor = before;
        if !filler(&tokens[cursor].value) {
            return Some(cursor);
        }
    }
}

/// Whether a clause ends right after the token at `index`. The full stop of "max. 5 MB" ends none,
/// the one of "5 MB max. 600x600 px" does.
fn clause_ends(text: &str, tokens: &[Token], index: usize) -> bool {
    let between = &text[tokens[index].end..tokens[index + 1].start];
    let after_number = || {
        index.checked_sub(1).is_some_and(|before| {
            matches!(
                text[tokens[before].end..tokens[index].start].trim(),
                "" | "("
            ) && (looks_numeric(&tokens[before])
                || pixel_word(&tokens[before].value)
                || size_unit(tokens, before).is_some())
        })
    };
    between.contains([',', ';', '!', '?'])
        || between.contains('.')
            && (!matches!(tokens[index].value.as_str(), "max" | "min") || after_number())
}

/// A number, or a small one in words: the "max" of "max one photo of 600x600 px" counts photos.
fn counts(token: &Token) -> bool {
    looks_numeric(token)
        || matches!(
            token.value.as_str(),
            "one" | "two" | "three" | "four" | "five"
        )
}

/// Words between a limit and its number that change neither.
fn filler(word: &str) -> bool {
    matches!(
        word,
        "image"
            | "images"
            | "photo"
            | "photos"
            | "picture"
            | "pictures"
            | "file"
            | "upload"
            | "dimension"
            | "dimensions"
            | "size"
            | "sizes"
            | "resolution"
            | "width"
            | "height"
            | "w"
            | "h"
            | "x"
            | "×"
            | "/"
            | "and"
            | "is"
            | "are"
            | "be"
            | "must"
            | "should"
            | "of"
            | "in"
            | "a"
            | "an"
            | "the"
            | "allowed"
            | "px"
            | "pixel"
            | "pixels"
    )
}

/// Words that make up a limit such as "no more than" or "at least".
fn limit_word(word: &str) -> bool {
    matches!(
        word,
        "at" | "least"
            | "most"
            | "up"
            | "upto"
            | "within"
            | "limited"
            | "to"
            | "no"
            | "not"
            | "never"
            | "cannot"
            | "can"
            | "t"
            | "than"
            | "less"
            | "smaller"
            | "lower"
            | "more"
            | "larger"
            | "bigger"
            | "greater"
            | "higher"
            | "exceed"
            | "under"
            | "below"
            | "or"
            | "equal"
            | "max"
            | "maximum"
            | "min"
            | "minimum"
            | "exact"
            | "exactly"
            | "="
            | "<="
            | ">="
            | "<"
            | "between"
            | "from"
    )
}

/// The nearest size qualifier before `number` in its clause. It never reaches past another number:
/// the "max" of "max 3 files, 5 MB" and the "min" of "min width 600 px, 50 KB max" count something
/// else.
fn size_qualifier_before(text: &str, tokens: &[Token], number: usize) -> Option<(Operator, usize)> {
    if let Some(lead) = lead_word(text, tokens, number)
        && let Some(comparison) = comparison_before(text, tokens, lead + 1)
    {
        return Some(comparison);
    }
    for index in (number.saturating_sub(8)..number).rev() {
        let next = |offset: usize| tokens.get(index + offset).map(|token| token.value.as_str());
        if clause_ends(text, tokens, index) {
            return None;
        }
        match tokens[index].value.as_str() {
            "min" | "minimum" | ">=" => return Some((Operator::Gte, index)),
            "max" | "maximum" | "limit" | "<=" => return Some((Operator::Lte, index)),
            "under" => return comparison_before(text, tokens, index + 1),
            "at" if next(1) == Some("least") => return Some((Operator::Gte, index)),
            "at" if next(1) == Some("most") => return Some((Operator::Lte, index)),
            "no" if next(1) == Some("less") && next(2) == Some("than") => {
                return Some((Operator::Gte, index));
            }
            "no" if next(1) == Some("more") && next(2) == Some("than") => {
                return Some((Operator::Lte, index));
            }
            _ if counts(&tokens[index]) => return None,
            _ => {}
        }
    }
    None
}

fn tokenize(text: &str) -> Vec<Token> {
    let mut result: Vec<Token> = Vec::new();
    let mut iterator = text.char_indices().peekable();
    while let Some((start, character)) = iterator.next() {
        if character.is_whitespace() || matches!(character, ',' | ';' | ':' | '(' | ')') {
            continue;
        }
        // "600*600"
        let times = character == '*'
            && result
                .last()
                .is_some_and(|token| looks_numeric(token) || pixel_word(&token.value))
            && text[start + 1..]
                .trim_start()
                .starts_with(|next: char| next.is_ascii_digit());
        let class = if times { 3 } else { token_class(character) };
        if class == 0 {
            continue;
        }
        let mut end = start + character.len_utf8();
        if class <= 2 {
            while let Some(&(next_start, next)) = iterator.peek() {
                if token_class(next) != class
                    && !(class == 1 && continues_number(text, start, next_start, &result))
                {
                    break;
                }
                iterator.next();
                end = next_start + next.len_utf8();
            }
        } else if matches!(character, '<' | '>')
            && iterator.peek().is_some_and(|(_, next)| *next == '=')
        {
            let (next_start, next) = iterator.next().expect("peeked symbol");
            end = next_start + next.len_utf8();
        }
        let value = match character {
            '*' => "×".into(),
            '≤' => "<=".into(),
            '≥' => ">=".into(),
            _ if class == 1 => text[start..end].replace(',', ""),
            _ => singular_type(text[start..end].to_ascii_lowercase()),
        };
        result.push(Token { start, end, value });
    }
    result
}

/// "JPEGs or PNGs" names the same file types as "JPEG or PNG".
fn singular_type(word: String) -> String {
    match word.strip_suffix('s') {
        Some(name) if image_type(name) || other_file_type(name) => name.into(),
        _ => word,
    }
}

/// The point of "1.5" and the comma of "1,024": the number that starts at `start` goes on after the
/// character at `at`. The comma of "600x600,500 KB" and of "1,5 MB" ends it.
fn continues_number(text: &str, start: usize, at: usize, before: &[Token]) -> bool {
    let mark = text.as_bytes()[at];
    if !matches!(mark, b'.' | b',') {
        return false;
    }
    let rest = &text[at + 1..];
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    if mark == b'.' {
        return digits > 0;
    }
    let group = text[start..at].rsplit(',').next().unwrap_or_default();
    let grouped = group.bytes().all(|byte| byte.is_ascii_digit())
        && (group.len() == 3 || group.len() < 3 && !text[start..at].contains(','));
    let next_size = before
        .last()
        .is_some_and(|token| matches!(token.value.as_str(), "x" | "×"))
        && rest[digits..]
            .trim_start()
            .to_ascii_lowercase()
            .starts_with(['k', 'm']);
    grouped && digits == 3 && !next_size
}

fn token_class(character: char) -> u8 {
    if character.is_ascii_digit() {
        1
    } else if character.is_alphabetic() {
        2
    } else if matches!(character, '×' | '/' | '=' | '<' | '>' | '≤' | '≥') {
        3
    } else {
        0
    }
}

fn integer(token: &Token) -> Option<u64> {
    token
        .value
        .bytes()
        .all(|byte| byte.is_ascii_digit())
        .then(|| token.value.parse().ok())
        .flatten()
}

fn decimal(token: &Token) -> Option<&str> {
    let mut dots = 0;
    token
        .value
        .bytes()
        .all(|byte| {
            if byte == b'.' {
                dots += 1;
                dots == 1
            } else {
                byte.is_ascii_digit()
            }
        })
        .then_some(token.value.as_str())
}

fn axis_field(value: &str) -> Option<Field> {
    match value {
        "width" | "wide" => Some(Field::ImageWidth),
        "height" | "high" | "tall" => Some(Field::ImageHeight),
        _ => None,
    }
}

/// How a pair such as "600 (W) x 400 (H)" labels its numbers.
fn side_name(value: &str) -> Option<Field> {
    match value {
        "w" => Some(Field::ImageWidth),
        "h" => Some(Field::ImageHeight),
        _ => axis_field(value),
    }
}

fn pixel_word(value: &str) -> bool {
    matches!(value, "px" | "pixel" | "pixels")
}

fn pixel_suffix(tokens: &[Token], value_index: usize) -> usize {
    if tokens
        .get(value_index + 1)
        .is_some_and(|token| pixel_word(&token.value))
    {
        value_index + 1
    } else {
        value_index
    }
}

fn numeric_constraint(id: &str, field: Field, op: Operator, value: u64) -> Constraint {
    Constraint {
        id: id.into(),
        field,
        op,
        value: ConstraintValue::Integer(value),
    }
}

fn unique_id(base: &str, ordinal: usize) -> String {
    if ordinal == 0 {
        base.into()
    } else {
        format!("{base}-{}", ordinal + 1)
    }
}

fn source_span(text: &str, start: usize, end: usize, ids: &[&str]) -> RequirementSourceSpan {
    RequirementSourceSpan {
        start,
        end,
        text: text[start..end].to_string(),
        constraint_ids: ids.iter().map(|id| (*id).to_string()).collect(),
    }
}

fn unresolved(text: &str, covered: &[bool]) -> Vec<UnresolvedRequirement> {
    let boundaries: Vec<usize> = text
        .char_indices()
        .map(|(index, _)| index)
        .chain(std::iter::once(text.len()))
        .collect();
    let mut result = Vec::new();
    let mut boundary = 0;
    while boundary + 1 < boundaries.len() {
        while boundary + 1 < boundaries.len() && covered[boundaries[boundary]] {
            boundary += 1;
        }
        let start_boundary = boundary;
        while boundary + 1 < boundaries.len() && !covered[boundaries[boundary]] {
            boundary += 1;
        }
        let start = boundaries[start_boundary];
        let end = boundaries[boundary];
        if start < end {
            let raw = &text[start..end];
            let leading = raw.len() - raw.trim_start_matches(unresolved_separator).len();
            let trailing = raw.len() - raw.trim_end_matches(unresolved_separator).len();
            let trimmed_start = start + leading;
            let trimmed_end = end.saturating_sub(trailing);
            if trimmed_start < trimmed_end
                && text[trimmed_start..trimmed_end]
                    .chars()
                    .any(char::is_alphanumeric)
            {
                result.push(UnresolvedRequirement {
                    start: trimmed_start,
                    end: trimmed_end,
                    text: text[trimmed_start..trimmed_end].to_string(),
                });
            }
        }
    }
    result
}

fn unresolved_separator(character: char) -> bool {
    character.is_whitespace() || matches!(character, ',' | ';' | ':' | '.' | '-' | '(' | ')' | '/')
}

fn requirement_clause_separator(character: char) -> bool {
    matches!(character, ',' | ';' | ':')
}

fn mark(covered: &mut [bool], start: usize, end: usize) {
    covered[start..end].fill(true);
}

fn overlaps(covered: &[bool], start: usize, end: usize) -> bool {
    covered[start..end].iter().any(|covered| *covered)
}
