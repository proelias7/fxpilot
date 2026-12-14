//! Buffer circular de linhas numeradas, para leitura incremental por cursor.

use std::collections::VecDeque;

pub struct LogBuf {
    pub seq: u64,
    pub lines: VecDeque<(u64, String)>,
    cap: usize,
}

impl LogBuf {
    pub fn new(cap: usize) -> Self {
        Self { seq: 0, lines: VecDeque::new(), cap }
    }

    pub fn push(&mut self, line: String) {
        self.seq += 1;
        self.lines.push_back((self.seq, line));
        if self.lines.len() > self.cap {
            self.lines.pop_front();
        }
    }

    /// Linhas depois de `since` e o cursor atual.
    pub fn since(&self, since: u64) -> (Vec<String>, u64) {
        (self.lines.iter().filter(|(seq, _)| *seq > since).map(|(_, l)| l.clone()).collect(), self.seq)
    }
}

/// Remove códigos de cor do FiveM (^1) e sequências ANSI.
pub fn clean(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '^' && chars.peek().is_some_and(char::is_ascii_digit) {
            chars.next();
        } else if c == '\u{1b}' {
            for d in chars.by_ref() {
                if d.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_remove_cores_do_fivem_e_ansi() {
        assert_eq!(clean("^3Couldn't find^7 resource"), "Couldn't find resource");
        assert_eq!(clean("\u{1b}[38;5;83m[script:hud]\u{1b}[0m ok"), "[script:hud] ok");
        assert_eq!(clean("2^10 fica, ^ sozinho fica"), "20 fica, ^ sozinho fica");
    }

    #[test]
    fn buffer_numera_descarta_o_mais_antigo_e_le_por_cursor() {
        let mut buf = LogBuf::new(3);
        for i in 1..=5 {
            buf.push(format!("linha {i}"));
        }
        let (all, cursor) = buf.since(0);
        assert_eq!(all, ["linha 3", "linha 4", "linha 5"]);
        assert_eq!(cursor, 5);
        assert_eq!(buf.since(4).0, ["linha 5"]);
        assert!(buf.since(5).0.is_empty());
    }
}
