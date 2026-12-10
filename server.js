import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { createClient } from '@libsql/client';
import { GoogleGenAI } from '@google/genai';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

// Daftar model berurutan dari utama ke cadangan (fallback)
const GEMINI_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite'
];

const MAX_RETRIES_PER_MODEL = 2;
const RETRY_BASE_DELAY_MS = 2000;

app.use(cors());
app.use(express.json({ limit: '15mb' }));
app.use(express.static(path.join(process.cwd(), 'public')));

// Inisialisasi Database (Turso Cloud di Vercel, atau SQLite /tmp di lokal)
const db = createClient({
  url: process.env.DATABASE_URL || 'file:/tmp/local_ulangan.db',
  authToken: process.env.DATABASE_AUTH_TOKEN || undefined,
});

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let dbInitialized = false;
async function initDB() {
  if (dbInitialized) return;

  const statements = [
    `CREATE TABLE IF NOT EXISTS exams (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      subject TEXT NOT NULL,
      pg_weight INTEGER NOT NULL DEFAULT 60,
      essay_weight INTEGER NOT NULL DEFAULT 40,
      kkm INTEGER NOT NULL DEFAULT 75,
      pg_keys_json TEXT NOT NULL,
      essay_rubrics_json TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      exam_id INTEGER NOT NULL,
      student_name TEXT NOT NULL,
      student_class TEXT NOT NULL,
      pg_correct INTEGER NOT NULL,
      pg_total INTEGER NOT NULL,
      pg_score REAL NOT NULL,
      essay_score REAL NOT NULL,
      final_score REAL NOT NULL,
      status TEXT NOT NULL,
      detail_json TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE
    )`
  ];

  for (const stmt of statements) {
    await db.execute(stmt);
  }
  dbInitialized = true;
}

// Helper: Susun prompt koreksi ujian
function buildGradingPrompt(pageCount, pgKeys = {}, essayRubrics = []) {
  const pgCount = Object.keys(pgKeys).length;

  return `
Anda adalah sistem korektor ujian sekolah otomatis yang sangat teliti.
Gambar yang dilampirkan adalah ${pageCount} halaman berurutan milik SATU siswa yang sama. Gabungkan informasi dari seluruh halaman tersebut.
Tugas Anda:
1. Baca identitas siswa (nama dan kelas) yang tertulis di lembar jawaban.
2. Deteksi jawaban Pilihan Ganda (A/B/C/D/E) yang disilang/dilingkari siswa untuk nomor 1 sampai ${pgCount} di seluruh halaman. Jika kosong atau ragu, isi "-".
3. Lakukan OCR tulisan tangan untuk setiap jawaban Esai siswa (termasuk jika jawaban esai bersambung ke halaman berikutnya), lalu berikan skor (0 sampai maxScore) dan alasan penilaian singkat berdasarkan rubrik berikut:
${JSON.stringify(essayRubrics, null, 2)}

Kembalikan HANYA JSON valid tanpa teks tambahan, dengan format persis seperti ini:
{
  "detectedName": "Nama siswa dari kertas atau kosong",
  "detectedClass": "Kelas dari kertas atau kosong",
  "pgAnswers": { "1": "A", "2": "B" },
  "essayResults": [
    {
      "no": 1,
      "studentText": "Hasil transkripsi tulisan tangan siswa",
      "score": 8,
      "maxScore": 10,
      "feedback": "Alasan singkat mengapa mendapat skor tersebut"
    }
  ]
}`;
}

// Helper: Cek apakah error API layak dicoba ulang (Rate Limit / Server Sibuk)
function isRetryableError(err) {
  const status = err?.status || err?.code;
  const msg = String(err?.message || '');
  return (
    status === 503 ||
    status === 429 ||
    msg.includes('503') ||
    msg.includes('429') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('RESOURCE_EXHAUSTED')
  );
}

// Helper: Panggil Gemini API Multi-Halaman dengan Retry & Model Fallback
async function gradeWithGemini(images, prompt) {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY belum diatur di Environment Variables.');
  }

  const imageParts = images.map((img) => ({
    inlineData: {
      data: img.base64,
      mimeType: img.mimeType || 'image/jpeg'
    }
  }));

  let lastError;

  for (const modelName of GEMINI_MODELS) {
    for (let attempt = 1; attempt <= MAX_RETRIES_PER_MODEL; attempt++) {
      try {
        console.log(`Mencoba koreksi dengan model: ${modelName} (percobaan ${attempt}/${MAX_RETRIES_PER_MODEL})...`);
        const response = await ai.models.generateContent({
          model: modelName,
          contents: [...imageParts, prompt],
          config: { responseMimeType: 'application/json' }
        });

        return {
          data: JSON.parse(response.text),
          modelUsed: modelName
        };
      } catch (err) {
        lastError = err;
        console.warn(`[${modelName}] Percobaan ${attempt}/${MAX_RETRIES_PER_MODEL} gagal: ${err.message}`);

        if (isRetryableError(err) && attempt < MAX_RETRIES_PER_MODEL) {
          await sleep(RETRY_BASE_DELAY_MS * attempt);
          continue;
        }
        break;
      }
    }
  }

  throw lastError || new Error('Semua model Gemini gagal merespons.');
}

// Route Halaman Utama
app.get('/', (req, res) => {
  res.sendFile(path.join(process.cwd(), 'public', 'index.html'));
});

// Middleware Inisialisasi DB untuk seluruh route /api
app.use('/api', async (req, res, next) => {
  try {
    await initDB();
    next();
  } catch (err) {
    console.error('DB Init Error:', err);
    res.status(500).json({ error: 'Gagal koneksi database: ' + err.message });
  }
});

// ENDPOINT 1: Simpan & Ambil Kunci Jawaban Ujian
app.post('/api/exams', async (req, res) => {
  try {
    const { title, subject, pgWeight, essayWeight, kkm, pgKeys, essayRubrics } = req.body;
    const result = await db.execute({
      sql: `INSERT INTO exams (title, subject, pg_weight, essay_weight, kkm, pg_keys_json, essay_rubrics_json)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: [title, subject, pgWeight, essayWeight, kkm, JSON.stringify(pgKeys), JSON.stringify(essayRubrics)]
    });
    res.json({ success: true, examId: Number(result.lastInsertRowid) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/exams/latest', async (req, res) => {
  try {
    const rs = await db.execute('SELECT * FROM exams ORDER BY id DESC LIMIT 1');
    if (rs.rows.length === 0) return res.json(null);

    const row = rs.rows[0];
    res.json({
      ...row,
      pg_keys: JSON.parse(row.pg_keys_json),
      essay_rubrics: JSON.parse(row.essay_rubrics_json)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ENDPOINT 2: Koreksi Foto Multi-Halaman
app.post('/api/grade', async (req, res) => {
  try {
    const { images, pgKeys, essayRubrics } = req.body;
    if (!Array.isArray(images) || images.length === 0) {
      return res.status(400).json({ error: 'Minimal 1 gambar lembar jawaban wajib diunggah.' });
    }

    const prompt = buildGradingPrompt(images.length, pgKeys, essayRubrics);
    const { data: aiResult, modelUsed } = await gradeWithGemini(images, prompt);

    res.json({
      success: true,
      provider: `Gemini (${modelUsed})`,
      data: aiResult
    });
  } catch (err) {
    console.error('Grading Error:', err);
    res.status(500).json({ error: 'Gagal memproses gambar dengan AI: ' + err.message });
  }
});

// ENDPOINT 3: Simpan Hasil Nilai & Ambil Rekap Kelas
app.post('/api/results', async (req, res) => {
  try {
    const {
      examId,
      studentName,
      studentClass,
      pgCorrect,
      pgTotal,
      pgScore,
      essayScore,
      finalScore,
      status,
      detail
    } = req.body;

    await db.execute({
      sql: `INSERT INTO results (exam_id, student_name, student_class, pg_correct, pg_total, pg_score, essay_score, final_score, status, detail_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [examId, studentName, studentClass, pgCorrect, pgTotal, pgScore, essayScore, finalScore, status, JSON.stringify(detail)]
    });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/results', async (req, res) => {
  try {
    const rs = await db.execute('SELECT * FROM results ORDER BY id DESC');
    res.json(rs.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/results/:id', async (req, res) => {
  try {
    await db.execute({ sql: 'DELETE FROM results WHERE id = ?', args: [req.params.id] });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Jalankan listener hanya saat di lokal (bukan di Vercel)
if (!process.env.VERCEL) {
  initDB().then(() => {
    app.listen(PORT, () => console.log(`Server berjalan di http://localhost:${PORT}`));
  });
}

export default app;
