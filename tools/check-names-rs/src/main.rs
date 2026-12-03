use std::collections::HashSet;
use std::env;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};
use std::thread;

#[derive(Clone, Debug, PartialEq, Eq)]
struct Finding {
    line: usize,
    name: String,
    index: usize,
}

fn is_identifier_start(byte: u8) -> bool {
    byte.is_ascii_alphabetic() || byte == b'_' || byte == b'$'
}

fn is_identifier_character(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'$'
}

fn is_python_identifier_start(byte: u8) -> bool {
    byte.is_ascii_alphabetic() || byte == b'_'
}

fn is_python_identifier_character(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn is_opener(byte: u8) -> bool {
    matches!(byte, b'(' | b'[' | b'{')
}

fn is_closer(byte: u8) -> bool {
    matches!(byte, b')' | b']' | b'}')
}

fn is_disallowed(name: &str) -> bool {
    if matches!(
        name,
        "tmp" | "cfg" | "res" | "obj" | "buf" | "idx" | "msg" | "el" | "cb" | "fn"
    ) {
        return true;
    }
    if name.len() == 1 {
        let byte = name.as_bytes()[0];
        if byte.is_ascii_alphabetic() {
            return !matches!(
                byte,
                b'i' | b'j'
                    | b'k'
                    | b'n'
                    | b'x'
                    | b'y'
                    | b'z'
                    | b'u'
                    | b'v'
                    | b't'
                    | b'w'
                    | b'h'
                    | b'r'
                    | b'g'
                    | b'b'
                    | b'a'
            );
        }
    }
    false
}

fn is_keyword_before_regex(word: &[u8]) -> bool {
    matches!(
        word,
        b"return"
            | b"typeof"
            | b"case"
            | b"of"
            | b"in"
            | b"delete"
            | b"void"
            | b"throw"
            | b"else"
            | b"do"
            | b"yield"
            | b"await"
            | b"new"
    )
}

fn is_not_a_method_name(name: &str) -> bool {
    matches!(
        name,
        "if" | "for"
            | "while"
            | "switch"
            | "with"
            | "function"
            | "return"
            | "typeof"
            | "await"
            | "void"
            | "delete"
            | "new"
            | "super"
    )
}

fn emit_masked(source: &[u8], from: usize, to: usize, output: &mut Vec<u8>) {
    let clamped_to = to.min(source.len());
    for &byte in &source[from..clamped_to] {
        output.push(if byte == b'\n' { b'\n' } else { b' ' });
    }
}

fn mask_javascript(source: &[u8]) -> Vec<u8> {
    let mut output = Vec::with_capacity(source.len());
    let mut template_brace_depths: Vec<usize> = Vec::new();
    let mut index = 0usize;
    let mut last_significant: u8 = 0;
    let mut last_word: Vec<u8> = Vec::new();
    let mut inside_template = false;

    while index < source.len() {
        let character = source[index];
        let next = source.get(index + 1).copied().unwrap_or(0);

        if inside_template {
            let mut end = index;
            while end < source.len()
                && source[end] != b'`'
                && !(source[end] == b'$' && source.get(end + 1).copied() == Some(b'{'))
            {
                end += if source[end] == b'\\' { 2 } else { 1 };
            }
            emit_masked(source, index, end, &mut output);
            if end >= source.len() {
                break;
            }
            if source[end] == b'`' {
                output.push(b' ');
                inside_template = false;
                last_significant = b'a';
                last_word.clear();
                index = end + 1;
            } else {
                output.extend_from_slice(b"  ");
                template_brace_depths.push(0);
                inside_template = false;
                last_significant = b'{';
                last_word.clear();
                index = end + 2;
            }
            continue;
        }

        if character == b'/' && next == b'/' {
            let mut end = index + 2;
            while end < source.len() && source[end] != b'\n' {
                end += 1;
            }
            emit_masked(source, index, end, &mut output);
            index = end;
            continue;
        }

        if character == b'/' && next == b'*' {
            let mut end = index + 2;
            let mut found_close = None;
            while end + 1 < source.len() {
                if source[end] == b'*' && source[end + 1] == b'/' {
                    found_close = Some(end + 2);
                    break;
                }
                end += 1;
            }
            let close_end = found_close.unwrap_or(source.len());
            emit_masked(source, index, close_end, &mut output);
            index = close_end;
            continue;
        }

        if character == b'"' || character == b'\'' {
            let mut end = index + 1;
            while end < source.len() && source[end] != character && source[end] != b'\n' {
                end += if source[end] == b'\\' { 2 } else { 1 };
            }
            let clamped_end = (end + 1).min(source.len());
            emit_masked(source, index, clamped_end, &mut output);
            last_significant = b'a';
            last_word.clear();
            index = clamped_end;
            continue;
        }

        if character == b'`' {
            output.push(b' ');
            inside_template = true;
            index += 1;
            continue;
        }

        if character == b'/' {
            let ends_expression = is_identifier_character(last_significant)
                || matches!(last_significant, b')' | b']' | b'}');
            let regex_allowed = last_significant == 0
                || !ends_expression
                || is_keyword_before_regex(&last_word);
            if regex_allowed {
                let mut end = index + 1;
                let mut inside_class = false;
                while end < source.len() && source[end] != b'\n' {
                    let regex_character = source[end];
                    if regex_character == b'\\' {
                        end += 2;
                        continue;
                    }
                    if regex_character == b'[' {
                        inside_class = true;
                    } else if regex_character == b']' {
                        inside_class = false;
                    } else if regex_character == b'/' && !inside_class {
                        break;
                    }
                    end += 1;
                }
                end += 1;
                while end < source.len() && source[end].is_ascii_lowercase() {
                    end += 1;
                }
                let clamped_end = end.min(source.len());
                emit_masked(source, index, clamped_end, &mut output);
                last_significant = b'a';
                last_word.clear();
                index = clamped_end;
                continue;
            }
        }

        if character == b'{' && !template_brace_depths.is_empty() {
            if let Some(top) = template_brace_depths.last_mut() {
                *top += 1;
            }
        } else if character == b'}' && !template_brace_depths.is_empty() {
            let is_zero = template_brace_depths.last().copied() == Some(0);
            if is_zero {
                template_brace_depths.pop();
                output.push(b' ');
                inside_template = true;
                index += 1;
                continue;
            }
            if let Some(top) = template_brace_depths.last_mut() {
                *top -= 1;
            }
        }

        output.push(character);
        if !character.is_ascii_whitespace() {
            last_significant = character;
            if is_identifier_character(character) {
                let previous_byte = if index > 0 { source[index - 1] } else { b' ' };
                if is_identifier_character(previous_byte) {
                    last_word.push(character);
                } else {
                    last_word.clear();
                    last_word.push(character);
                }
            } else {
                last_word.clear();
            }
        }
        index += 1;
    }

    output
}

fn matching_closer(code: &[u8], open_index: usize) -> Option<usize> {
    let mut depth = 0isize;
    for (offset, &byte) in code[open_index..].iter().enumerate() {
        if is_opener(byte) {
            depth += 1;
        } else if is_closer(byte) {
            depth -= 1;
            if depth == 0 {
                return Some(open_index + offset);
            }
        }
    }
    None
}

fn matching_opener(code: &[u8], close_index: usize) -> Option<usize> {
    let mut depth = 0isize;
    for index in (0..=close_index).rev() {
        let byte = code[index];
        if is_closer(byte) {
            depth += 1;
        } else if is_opener(byte) {
            depth -= 1;
            if depth == 0 {
                return Some(index);
            }
        }
    }
    None
}

struct PartSlice<'a> {
    bytes: &'a [u8],
    start: usize,
}

fn split_top_level(text: &[u8], base_index: usize) -> Vec<PartSlice<'_>> {
    let mut parts = Vec::new();
    let mut depth = 0isize;
    let mut part_start = 0usize;
    for index in 0..=text.len() {
        if index == text.len() || (text[index] == b',' && depth == 0) {
            parts.push(PartSlice {
                bytes: &text[part_start..index],
                start: base_index + part_start,
            });
            part_start = index + 1;
        } else if is_opener(text[index]) {
            depth += 1;
        } else if is_closer(text[index]) {
            depth -= 1;
        }
    }
    parts
}

fn top_level_index_of(text: &[u8], target: u8) -> Option<usize> {
    let mut depth = 0isize;
    for (index, &character) in text.iter().enumerate() {
        if is_opener(character) {
            depth += 1;
        } else if is_closer(character) {
            depth -= 1;
        } else if depth == 0 && character == target {
            if target != b'=' {
                return Some(index);
            }
            let before = if index > 0 { text[index - 1] } else { 0 };
            let after = text.get(index + 1).copied().unwrap_or(0);
            if after != b'='
                && after != b'>'
                && before != b'='
                && before != b'!'
                && before != b'<'
                && before != b'>'
            {
                return Some(index);
            }
        }
    }
    None
}

fn trim_ascii_range(text: &[u8]) -> (usize, usize) {
    let mut left = 0usize;
    while left < text.len() && text[left].is_ascii_whitespace() {
        left += 1;
    }
    let mut right = text.len();
    while right > left && text[right - 1].is_ascii_whitespace() {
        right -= 1;
    }
    (left, right)
}

fn read_js_identifier_at(text: &[u8]) -> Option<String> {
    let first = text.first().copied()?;
    if !is_identifier_start(first) {
        return None;
    }
    let mut end = 1usize;
    while end < text.len() && is_identifier_character(text[end]) {
        end += 1;
    }
    String::from_utf8(text[..end].to_vec()).ok()
}

fn collect_bindings(pattern_text: &[u8], base_index: usize, found: &mut Vec<(String, usize)>) {
    let (left, right) = trim_ascii_range(pattern_text);
    let text = &pattern_text[left..right];
    let start = base_index + left;
    if text.is_empty() {
        return;
    }
    if text[0] == b'[' || text[0] == b'{' {
        let Some(close_index) = matching_closer(text, 0) else {
            return;
        };
        let inner = &text[1..close_index];
        for part in split_top_level(inner, start + 1) {
            let mut element_bytes = part.bytes;
            let mut element_start = part.start;
            if let Some(default_index) = top_level_index_of(element_bytes, b'=') {
                element_bytes = &element_bytes[..default_index];
            }
            if text[0] == b'{' {
                if let Some(colon_index) = top_level_index_of(element_bytes, b':') {
                    element_start += colon_index + 1;
                    element_bytes = &element_bytes[colon_index + 1..];
                }
            }
            let (elem_left, _) = trim_ascii_range(element_bytes);
            if element_bytes[elem_left..].starts_with(b"...") {
                let skip = elem_left + 3;
                collect_bindings(&element_bytes[skip..], element_start + skip, found);
            } else {
                collect_bindings(element_bytes, element_start, found);
            }
        }
        return;
    }

    let mut stripped_offset = 0usize;
    if text.starts_with(b"...") {
        stripped_offset = 3;
        while stripped_offset < text.len() && text[stripped_offset].is_ascii_whitespace() {
            stripped_offset += 1;
        }
    }
    if let Some(name) = read_js_identifier_at(&text[stripped_offset..]) {
        found.push((name, start + stripped_offset));
    }
}

fn collect_parameters(code: &[u8], open_index: usize, found: &mut Vec<(String, usize)>) {
    let Some(close_index) = matching_closer(code, open_index) else {
        return;
    };
    let inner = &code[open_index + 1..close_index];
    for part in split_top_level(inner, open_index + 1) {
        let binding_text = match top_level_index_of(part.bytes, b'=') {
            Some(default_index) => &part.bytes[..default_index],
            None => part.bytes,
        };
        collect_bindings(binding_text, part.start, found);
    }
}

fn continues_across_newline(code: &[u8], newline_index: usize) -> bool {
    let mut has_previous = false;
    let mut previous = 0u8;
    let mut cursor = newline_index;
    while cursor > 0 {
        cursor -= 1;
        if !code[cursor].is_ascii_whitespace() {
            previous = code[cursor];
            has_previous = true;
            break;
        }
    }
    let mut after = newline_index + 1;
    while after < code.len() && code[after].is_ascii_whitespace() {
        after += 1;
    }
    let following = code.get(after).copied().unwrap_or(0);
    let prev_continues = has_previous
        && matches!(
            previous,
            b',' | b'='
                | b'+'
                | b'-'
                | b'*'
                | b'/'
                | b'&'
                | b'|'
                | b'?'
                | b':'
                | b'('
                | b'<'
                | b'>'
                | b'.'
                | b'%'
                | b'^'
                | b'!'
                | b'~'
        );
    let next_continues = matches!(
        following,
        b'.' | b'?'
            | b':'
            | b'+'
            | b'-'
            | b'*'
            | b'/'
            | b'&'
            | b'|'
            | b','
            | b'='
            | b'<'
            | b'>'
            | b'%'
            | b'^'
    );
    prev_continues || next_continues
}

fn skip_initializer(code: &[u8], start_index: usize) -> usize {
    let mut depth = 0isize;
    let mut index = start_index;
    while index < code.len() {
        let character = code[index];
        if is_opener(character) {
            depth += 1;
        } else if is_closer(character) {
            if depth == 0 {
                return index;
            }
            depth -= 1;
        } else if depth == 0 && (character == b',' || character == b';') {
            return index;
        } else if depth == 0
            && is_identifier_start(character)
            && !is_identifier_character(if index > 0 { code[index - 1] } else { b' ' })
        {
            let mut end = index + 1;
            while end < code.len() && is_identifier_character(code[end]) {
                end += 1;
            }
            let word = &code[index..end];
            if word == b"of" || word == b"in" {
                return index;
            }
            index = end - 1;
        } else if depth == 0 && character == b'\n' && !continues_across_newline(code, index) {
            return index;
        }
        index += 1;
    }
    code.len()
}

fn collect_declarators(code: &[u8], start_index: usize, found: &mut Vec<(String, usize)>) {
    let mut index = start_index;
    while index < code.len() {
        while index < code.len() && code[index].is_ascii_whitespace() {
            index += 1;
        }
        if index >= code.len() {
            return;
        }
        if code[index] == b'[' || code[index] == b'{' {
            let Some(close_index) = matching_closer(code, index) else {
                return;
            };
            collect_bindings(&code[index..close_index + 1], index, found);
            index = close_index + 1;
        } else {
            let Some(name) = read_js_identifier_at(&code[index..code.len().min(index + 80)]) else {
                return;
            };
            let length = name.len();
            found.push((name, index));
            index += length;
        }
        index = skip_initializer(code, index);
        if code.get(index).copied() != Some(b',') {
            return;
        }
        index += 1;
    }
}

fn starts_method_definition(code: &[u8], name_index: usize) -> bool {
    let mut index = name_index as isize - 1;
    loop {
        while index >= 0 && code[index as usize].is_ascii_whitespace() {
            index -= 1;
        }
        if index >= 0 && code[index as usize] == b'*' {
            index -= 1;
            continue;
        }
        let mut word_start = index;
        while word_start >= 0 && is_identifier_character(code[word_start as usize]) {
            word_start -= 1;
        }
        let slice_start = (word_start + 1) as usize;
        let slice_end = (index + 1) as usize;
        let modifier = &code[slice_start..slice_end];
        if !matches!(modifier, b"static" | b"async" | b"get" | b"set") {
            break;
        }
        index = word_start;
    }
    index < 0 || matches!(code[index as usize], b'{' | b'}' | b';' | b',')
}

fn collect_method_parameters(code: &[u8], open_index: usize, found: &mut Vec<(String, usize)>) {
    let Some(close_index) = matching_closer(code, open_index) else {
        return;
    };
    let mut after_index = close_index + 1;
    while after_index < code.len() && code[after_index].is_ascii_whitespace() {
        after_index += 1;
    }
    if code.get(after_index).copied() == Some(b'{') {
        collect_parameters(code, open_index, found);
    }
}

fn has_preceding_dot_or_ident(code: &[u8], index: usize) -> bool {
    if index == 0 {
        return false;
    }
    let previous_byte = code[index - 1];
    previous_byte == b'.' || is_identifier_character(previous_byte)
}

fn find_javascript_bindings(code: &[u8]) -> Vec<(String, usize)> {
    let mut found = Vec::new();
    let length = code.len();
    let mut index = 0usize;

    while index < length {
        let byte = code[index];
        if byte == b'=' && code.get(index + 1).copied() == Some(b'>') {
            let mut before = index;
            while before > 0 && code[before - 1].is_ascii_whitespace() {
                before -= 1;
            }
            if before > 0 && code[before - 1] == b')' {
                if let Some(open_index) = matching_opener(code, before - 1) {
                    collect_parameters(code, open_index, &mut found);
                }
            } else if before > 0 && is_identifier_character(code[before - 1]) {
                let mut word_start = before - 1;
                while word_start > 0 && is_identifier_character(code[word_start - 1]) {
                    word_start -= 1;
                }
                if let Ok(name) = std::str::from_utf8(&code[word_start..before]) {
                    found.push((name.to_owned(), word_start));
                }
            }
            index += 2;
            continue;
        }

        if byte == b']' {
            let mut after = index + 1;
            while after < length && code[after].is_ascii_whitespace() {
                after += 1;
            }
            if code.get(after).copied() == Some(b'(') {
                if let Some(key_open_index) = matching_opener(code, index) {
                    if starts_method_definition(code, key_open_index) {
                        collect_method_parameters(code, after, &mut found);
                    }
                }
            }
            index += 1;
            continue;
        }

        if is_identifier_start(byte) {
            let mut word_end = index + 1;
            while word_end < length && is_identifier_character(code[word_end]) {
                word_end += 1;
            }
            if !has_preceding_dot_or_ident(code, index) {
                let word = &code[index..word_end];
                if matches!(word, b"const" | b"let" | b"var") {
                    let mut after = word_end;
                    while after < length && code[after].is_ascii_whitespace() {
                        after += 1;
                    }
                    let blocked = after < length
                        && matches!(code[after], b':' | b'=' | b',' | b';' | b')');
                    if !blocked {
                        collect_declarators(code, word_end, &mut found);
                    }
                } else if word == b"function" {
                    let mut cursor = word_end;
                    while cursor < length && code[cursor].is_ascii_whitespace() {
                        cursor += 1;
                    }
                    if code.get(cursor).copied() == Some(b'*') {
                        cursor += 1;
                        while cursor < length && code[cursor].is_ascii_whitespace() {
                            cursor += 1;
                        }
                    }
                    let mut function_name: Option<(String, usize)> = None;
                    if cursor < length && is_identifier_start(code[cursor]) {
                        let name_start = cursor;
                        cursor += 1;
                        while cursor < length && is_identifier_character(code[cursor]) {
                            cursor += 1;
                        }
                        if let Ok(name) = std::str::from_utf8(&code[name_start..cursor]) {
                            function_name = Some((name.to_owned(), name_start));
                        }
                        while cursor < length && code[cursor].is_ascii_whitespace() {
                            cursor += 1;
                        }
                    }
                    if code.get(cursor).copied() == Some(b'<') {
                        let mut type_cursor = cursor + 1;
                        while type_cursor < length
                            && code[type_cursor] != b'>'
                            && code[type_cursor] != b'('
                        {
                            type_cursor += 1;
                        }
                        if code.get(type_cursor).copied() == Some(b'>') {
                            cursor = type_cursor + 1;
                            while cursor < length && code[cursor].is_ascii_whitespace() {
                                cursor += 1;
                            }
                        }
                    }
                    if code.get(cursor).copied() == Some(b'(') {
                        if let Some(named) = function_name {
                            found.push(named);
                        }
                        collect_parameters(code, cursor, &mut found);
                    }
                } else if let Ok(name) = std::str::from_utf8(word) {
                    let mut after = word_end;
                    while after < length && code[after].is_ascii_whitespace() {
                        after += 1;
                    }
                    if code.get(after).copied() == Some(b'(')
                        && !is_not_a_method_name(name)
                        && starts_method_definition(code, index)
                    {
                        collect_method_parameters(code, after, &mut found);
                    }
                }
            }
            index = word_end;
            continue;
        }

        index += 1;
    }

    found
}

fn mask_python(source: &[u8]) -> Vec<u8> {
    let mut output = Vec::with_capacity(source.len());
    let mut index = 0usize;
    while index < source.len() {
        let character = source[index];
        if character == b'#' {
            let mut end = index + 1;
            while end < source.len() && source[end] != b'\n' {
                end += 1;
            }
            emit_masked(source, index, end, &mut output);
            index = end;
        } else if character == b'"' || character == b'\'' {
            let triple = source.get(index + 1).copied() == Some(character)
                && source.get(index + 2).copied() == Some(character);
            let delimiter_length = if triple { 3 } else { 1 };
            let mut end = index + delimiter_length;
            while end < source.len() {
                let matches_delimiter = if triple {
                    source[end..].starts_with(&[character, character, character])
                } else {
                    source[end] == character
                };
                if matches_delimiter {
                    break;
                }
                if !triple && source[end] == b'\n' {
                    break;
                }
                end += if source[end] == b'\\' { 2 } else { 1 };
            }
            let close_end = (end + delimiter_length).min(source.len());
            emit_masked(source, index, close_end, &mut output);
            index = close_end;
        } else {
            output.push(character);
            index += 1;
        }
    }
    output
}

fn python_names_in(target_text: &[u8], base_index: usize, found: &mut Vec<(String, usize)>) {
    if target_text.contains(&b'.') {
        return;
    }
    let mut index = 0usize;
    while index < target_text.len() {
        if is_python_identifier_character(target_text[index]) {
            let mut after = index + 1;
            while after < target_text.len() && target_text[after].is_ascii_whitespace() {
                after += 1;
            }
            if target_text.get(after).copied() == Some(b'[') {
                return;
            }
        }
        index += 1;
    }

    let mut scan = 0usize;
    while scan < target_text.len() {
        if is_python_identifier_start(target_text[scan]) {
            let mut end = scan + 1;
            while end < target_text.len() && is_python_identifier_character(target_text[end]) {
                end += 1;
            }
            if let Ok(name) = std::str::from_utf8(&target_text[scan..end]) {
                found.push((name.to_owned(), base_index + scan));
            }
            scan = end;
        } else {
            scan += 1;
        }
    }
}

fn match_python_assignment_target(line_bytes: &[u8]) -> Option<(usize, usize)> {
    let mut cursor = 0usize;
    while cursor < line_bytes.len() && matches!(line_bytes[cursor], b' ' | b'\t') {
        cursor += 1;
    }
    let target_start = cursor;
    if cursor < line_bytes.len() && matches!(line_bytes[cursor], b'(' | b'[') {
        cursor += 1;
        while cursor < line_bytes.len() && line_bytes[cursor].is_ascii_whitespace() {
            cursor += 1;
        }
    }
    if cursor < line_bytes.len() && line_bytes[cursor] == b'*' {
        cursor += 1;
    }
    if cursor >= line_bytes.len() || !is_python_identifier_start(line_bytes[cursor]) {
        return None;
    }
    cursor += 1;
    while cursor < line_bytes.len() && is_python_identifier_character(line_bytes[cursor]) {
        cursor += 1;
    }

    loop {
        let saved = cursor;
        while cursor < line_bytes.len() && line_bytes[cursor].is_ascii_whitespace() {
            cursor += 1;
        }
        if cursor >= line_bytes.len() || line_bytes[cursor] != b',' {
            cursor = saved;
            break;
        }
        cursor += 1;
        while cursor < line_bytes.len() && line_bytes[cursor].is_ascii_whitespace() {
            cursor += 1;
        }
        if cursor < line_bytes.len() && line_bytes[cursor] == b'*' {
            cursor += 1;
        }
        if cursor >= line_bytes.len() || !is_python_identifier_start(line_bytes[cursor]) {
            return None;
        }
        cursor += 1;
        while cursor < line_bytes.len() && is_python_identifier_character(line_bytes[cursor]) {
            cursor += 1;
        }
    }

    let before_close = cursor;
    while cursor < line_bytes.len() && line_bytes[cursor].is_ascii_whitespace() {
        cursor += 1;
    }
    if cursor < line_bytes.len() && matches!(line_bytes[cursor], b')' | b']') {
        cursor += 1;
    } else {
        cursor = before_close;
    }
    let target_end = cursor;

    while cursor < line_bytes.len() && line_bytes[cursor].is_ascii_whitespace() {
        cursor += 1;
    }
    if cursor < line_bytes.len() && line_bytes[cursor] == b':' {
        cursor += 1;
        while cursor < line_bytes.len() && line_bytes[cursor] != b'=' {
            cursor += 1;
        }
    }

    let rest = &line_bytes[cursor..];
    let after_op = if rest.starts_with(b"//=") || rest.starts_with(b"**=") || rest.starts_with(b">>=") || rest.starts_with(b"<<=") {
        cursor + 3
    } else if rest.len() >= 2
        && rest[1] == b'='
        && matches!(
            rest[0],
            b'-' | b'+' | b'*' | b'/' | b'%' | b'|' | b'&' | b'^' | b'@'
        )
    {
        cursor + 2
    } else if rest.first().copied() == Some(b'=') {
        cursor + 1
    } else {
        return None;
    };

    if line_bytes.get(after_op).copied() == Some(b'=') {
        return None;
    }
    Some((target_start, target_end))
}

fn find_python_bindings(code: &[u8]) -> Vec<(String, usize)> {
    let mut found = Vec::new();
    let length = code.len();
    let mut index = 0usize;

    while index < length {
        if is_python_identifier_start(code[index]) {
            let word_start = index;
            let mut word_end = index + 1;
            while word_end < length && is_python_identifier_character(code[word_end]) {
                word_end += 1;
            }
            let preceded_by_word = word_start > 0 && is_python_identifier_character(code[word_start - 1]);
            if !preceded_by_word {
                let word = &code[word_start..word_end];
                if word == b"def" {
                    let mut after = word_end;
                    if after < length && code[after].is_ascii_whitespace() {
                        while after < length && code[after].is_ascii_whitespace() {
                            after += 1;
                        }
                        if after < length && is_python_identifier_start(code[after]) {
                            let name_start = after;
                            after += 1;
                            while after < length && is_python_identifier_character(code[after]) {
                                after += 1;
                            }
                            let name_end = after;
                            while after < length && code[after].is_ascii_whitespace() {
                                after += 1;
                            }
                            if code.get(after).copied() == Some(b'(') {
                                if let Ok(function_name) = std::str::from_utf8(&code[name_start..name_end]) {
                                    found.push((function_name.to_owned(), name_start));
                                }
                                if let Some(close_index) = matching_closer(code, after) {
                                    let inner = &code[after + 1..close_index];
                                    for part in split_top_level(inner, after + 1) {
                                        let mut cursor = 0usize;
                                        while cursor < part.bytes.len() && part.bytes[cursor].is_ascii_whitespace() {
                                            cursor += 1;
                                        }
                                        if part.bytes[cursor..].starts_with(b"**") {
                                            cursor += 2;
                                        } else if part.bytes.get(cursor).copied() == Some(b'*') {
                                            cursor += 1;
                                        }
                                        while cursor < part.bytes.len() && part.bytes[cursor].is_ascii_whitespace() {
                                            cursor += 1;
                                        }
                                        if cursor < part.bytes.len() && is_python_identifier_start(part.bytes[cursor]) {
                                            let param_start = cursor;
                                            cursor += 1;
                                            while cursor < part.bytes.len()
                                                && is_python_identifier_character(part.bytes[cursor])
                                            {
                                                cursor += 1;
                                            }
                                            if let Ok(param_name) = std::str::from_utf8(&part.bytes[param_start..cursor]) {
                                                if param_name != "self" && param_name != "cls" {
                                                    found.push((param_name.to_owned(), part.start + param_start));
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                } else if word == b"for" {
                    let mut target_start = word_end;
                    if target_start < length && code[target_start].is_ascii_whitespace() {
                        while target_start < length && code[target_start].is_ascii_whitespace() {
                            target_start += 1;
                        }
                        let mut line_end = target_start;
                        while line_end < length && code[line_end] != b'\n' {
                            line_end += 1;
                        }
                        let mut scan = target_start;
                        while scan < line_end {
                            if code[scan].is_ascii_whitespace() {
                                let ws_start = scan;
                                while scan < line_end && code[scan].is_ascii_whitespace() {
                                    scan += 1;
                                }
                                let after_in = scan + 2;
                                if scan + 2 <= line_end
                                    && &code[scan..after_in] == b"in"
                                    && (after_in == length || !is_python_identifier_character(code[after_in]))
                                {
                                    if ws_start > target_start {
                                        python_names_in(&code[target_start..ws_start], target_start, &mut found);
                                    }
                                    break;
                                }
                            } else {
                                scan += 1;
                            }
                        }
                    }
                }
            }
            index = word_end;
            continue;
        }
        index += 1;
    }

    let mut depth = 0isize;
    let mut line_start = 0usize;
    for position in 0..=length {
        if position == length || code[position] == b'\n' {
            if depth == 0 {
                let line_bytes = &code[line_start..position];
                if let Some((target_start, target_end)) = match_python_assignment_target(line_bytes) {
                    python_names_in(
                        &line_bytes[target_start..target_end],
                        line_start + target_start,
                        &mut found,
                    );
                }
            }
            line_start = position + 1;
        } else if is_opener(code[position]) {
            depth += 1;
        } else if is_closer(code[position]) {
            depth = (depth - 1).max(0);
        }
    }

    found
}

fn collect_findings(code: &[u8], raw_bindings: Vec<(String, usize)>) -> Vec<Finding> {
    let mut newline_positions = Vec::new();
    for (position, &byte) in code.iter().enumerate() {
        if byte == b'\n' {
            newline_positions.push(position);
        }
    }

    let mut seen: HashSet<(usize, String)> = HashSet::new();
    let mut findings = Vec::new();
    for (name, byte_index) in raw_bindings {
        if !is_disallowed(&name) {
            continue;
        }
        if !seen.insert((byte_index, name.clone())) {
            continue;
        }
        let line = newline_positions.partition_point(|&newline_offset| newline_offset < byte_index) + 1;
        findings.push(Finding {
            line,
            name,
            index: byte_index,
        });
    }
    findings.sort_by_key(|item| item.index);
    findings
}

fn find_abbreviated_names(source: &[u8]) -> Vec<Finding> {
    let code = mask_javascript(source);
    let bindings = find_javascript_bindings(&code);
    collect_findings(&code, bindings)
}

fn find_abbreviated_python_names(source: &[u8]) -> Vec<Finding> {
    let code = mask_python(source);
    let bindings = find_python_bindings(&code);
    collect_findings(&code, bindings)
}

fn is_scanned_path(raw_path: &str) -> bool {
    let normalized = raw_path.replace('\\', "/");
    if normalized.contains(".min.") || normalized.contains(".generated.") {
        return false;
    }
    for segment in normalized.split('/') {
        if matches!(segment, "vendor" | "dist" | "generated" | "node_modules") {
            return false;
        }
    }
    if normalized.ends_with(".py") {
        return normalized.starts_with("src/")
            || normalized.starts_with("scripts/")
            || normalized.starts_with("bench/")
            || normalized.starts_with("tests/");
    }
    let is_js_like = normalized.ends_with(".js") || normalized.ends_with(".mjs") || normalized.ends_with(".ts");
    if !is_js_like {
        return false;
    }
    if normalized.starts_with("src/")
        || normalized.starts_with("scripts/")
        || normalized.starts_with("bin/")
        || normalized.starts_with("bench/")
        || normalized.starts_with("tests/")
    {
        return true;
    }
    if let Some(after_packages) = normalized.strip_prefix("packages/") {
        if let Some(slash_index) = after_packages.find('/') {
            return after_packages[slash_index + 1..].starts_with("src/");
        }
    }
    false
}

fn tracked_files(root: &Path) -> Result<Vec<String>, String> {
    let output = Command::new("git")
        .args(["ls-files"])
        .current_dir(root)
        .output()
        .map_err(|error| format!("git ls-files failed: {error}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("git ls-files failed: {}", stderr.trim()));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    Ok(stdout
        .lines()
        .filter(|line| !line.is_empty())
        .map(str::to_owned)
        .collect())
}

fn scan_file(root: &Path, file_path: &str) -> Result<Vec<Finding>, String> {
    let full_path = root.join(file_path);
    let bytes = fs::read(&full_path).map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            format!("Source file not found: {file_path}")
        } else {
            error.to_string()
        }
    })?;
    if file_path.ends_with(".py") {
        Ok(find_abbreviated_python_names(&bytes))
    } else {
        Ok(find_abbreviated_names(&bytes))
    }
}

fn escape_json_string(value: &str) -> String {
    let mut escaped = String::with_capacity(value.len() + 2);
    escaped.push('"');
    for character in value.chars() {
        match character {
            '"' => escaped.push_str("\\\""),
            '\\' => escaped.push_str("\\\\"),
            '\n' => escaped.push_str("\\n"),
            '\r' => escaped.push_str("\\r"),
            '\t' => escaped.push_str("\\t"),
            _ => escaped.push(character),
        }
    }
    escaped.push('"');
    escaped
}

fn print_findings_json(findings: &[Finding]) {
    let mut output = String::from("[");
    for (position, finding) in findings.iter().enumerate() {
        if position > 0 {
            output.push(',');
        }
        output.push_str(&format!(
            "{{\"line\":{},\"name\":{}}}",
            finding.line,
            escape_json_string(&finding.name)
        ));
    }
    output.push(']');
    println!("{output}");
}

fn run() -> Result<bool, String> {
    let arguments: Vec<String> = env::args().skip(1).collect();
    let mut root = env::current_dir().map_err(|error| error.to_string())?;
    let mut explicit_paths: Vec<String> = Vec::new();
    let mut stdin_mode: Option<&str> = None;

    let mut argument_index = 0usize;
    while argument_index < arguments.len() {
        let argument = &arguments[argument_index];
        if argument == "--root" {
            let value = arguments
                .get(argument_index + 1)
                .ok_or_else(|| "Pass a directory path after --root.".to_owned())?;
            root = PathBuf::from(value);
            argument_index += 2;
        } else if argument == "--check-text-js" {
            stdin_mode = Some("js");
            argument_index += 1;
        } else if argument == "--check-text-py" {
            stdin_mode = Some("py");
            argument_index += 1;
        } else {
            explicit_paths.push(argument.clone());
            argument_index += 1;
        }
    }

    if let Some(language) = stdin_mode {
        let mut buffer = Vec::new();
        io::stdin()
            .read_to_end(&mut buffer)
            .map_err(|error| error.to_string())?;
        let findings = if language == "py" {
            find_abbreviated_python_names(&buffer)
        } else {
            find_abbreviated_names(&buffer)
        };
        print_findings_json(&findings);
        return Ok(true);
    }

    let paths = if explicit_paths.is_empty() {
        tracked_files(&root)?
            .into_iter()
            .filter(|path| is_scanned_path(path))
            .collect()
    } else {
        explicit_paths
    };

    let worker_count = thread::available_parallelism()
        .map(|count| count.get())
        .unwrap_or(4)
        .min(paths.len().max(1));

    let results: Vec<Result<Vec<Finding>, String>> = if paths.len() <= 8 || worker_count <= 1 {
        paths.iter().map(|path| scan_file(&root, path)).collect()
    } else {
        let chunk_size = paths.len().div_ceil(worker_count);
        thread::scope(|scope| {
            let mut handles = Vec::new();
            for chunk in paths.chunks(chunk_size) {
                let root_ref = &root;
                handles.push(scope.spawn(move || {
                    chunk
                        .iter()
                        .map(|path| scan_file(root_ref, path))
                        .collect::<Vec<_>>()
                }));
            }
            let mut merged = Vec::with_capacity(paths.len());
            for handle in handles {
                match handle.join() {
                    Ok(chunk_results) => merged.extend(chunk_results),
                    Err(_) => merged.push(Err("worker thread panicked".to_owned())),
                }
            }
            merged
        })
    };

    let mut problem_count = 0usize;
    for (file_path, outcome) in paths.iter().zip(results.into_iter()) {
        let findings = outcome?;
        for finding in findings {
            eprintln!(
                "{}:{}  `{}` is a short name. Rename it to what it holds (for example thirdVertexOffset, not c).",
                file_path, finding.line, finding.name
            );
            problem_count += 1;
        }
    }

    if problem_count > 0 {
        eprintln!(
            "{problem_count} short name(s). Allowed short names: i j k n, x y z u v, t, w h, r g b a, _. Never tmp, cfg, res, obj, buf, idx, msg, el, cb, fn."
        );
        return Ok(false);
    }

    println!("check-names: clean");
    Ok(true)
}

fn main() -> ExitCode {
    match run() {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::from(1),
        Err(message) => {
            eprintln!("check-names: {message}");
            ExitCode::from(1)
        }
    }
}
