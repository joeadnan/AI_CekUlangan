-- Tabel Paket Ujian & Kunci Jawaban
CREATE TABLE IF NOT EXISTS exams (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    subject TEXT NOT NULL,
    pg_weight INTEGER NOT NULL DEFAULT 60,
    essay_weight INTEGER NOT NULL DEFAULT 40,
    kkm INTEGER NOT NULL DEFAULT 75,
    pg_keys_json TEXT NOT NULL,      -- Format JSON: {"1":"A", "2":"C", ...}
    essay_rubrics_json TEXT NOT NULL,-- Format JSON: [{"no":1, "question":"...", "rubric":"...", "maxScore":10}]
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Tabel Hasil Koreksi Siswa
CREATE TABLE IF NOT EXISTS results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    exam_id INTEGER NOT NULL,
    student_name TEXT NOT NULL,
    student_class TEXT NOT NULL,
    pg_correct INTEGER NOT NULL,
    pg_total INTEGER NOT NULL,
    pg_score REAL NOT NULL,
    essay_score REAL NOT NULL,
    final_score REAL NOT NULL,
    status TEXT NOT NULL,            -- 'Tuntas' atau 'Remedial'
    detail_json TEXT NOT NULL,       -- Detail per nomor PG & Esai (OCR + alasan AI)
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE
);