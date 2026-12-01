import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { createClient } from '@libsql/client';
import { GoogleGenAI } from '@google/genai';
import path from 'path';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: '15mb' }));

// Sajikan file statis (style.css, app.js) dengan path absolut
app.use(express.static(path.join(__dirname, 'public')));

// Route eksplisit untuk halaman utama
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Inisialisasi Database (Turso Cloud di Vercel, atau /tmp lokal)
const db = createClient({
  url: process.env.DATABASE_URL || 'file:/tmp/local_ulangan.db',
  authToken: process.env.DATABASE_AUTH_TOKEN || undefined,
});

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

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

app.use('/api', async (req, res, next) => {
  try {
    await initDB();
    next();
  } catch (err) {
    console.error('DB Init Error:', err);
    res.status(500).json({ error: 'Gagal koneksi database: ' + err.message });
  }
});

// --- AI 1: GEMINI API MULTI-HALAMAN (UTAMA) ---
async function gradeWithGemini(images, prompt) {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY belum diatur.');
  }

  const imageParts = images.map(img => ({
    inlineData: { data: img.base64, mimeType: img.mimeType || 'image/jpeg' }
  }));

  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash',
    contents: [...imageParts, prompt],
    config: { responseMimeType: 'application/json' }
  });

  return JSON.parse(response.text);
}

// --- AI 2: OPENROUTER VISION GRATIS MULTI-HALAMAN (CADANGAN) ---
async function gradeWithOpenRouter(images, prompt) {
  if (!process.env.OPENROUTER_API_KEY) {
    throw new Error('OPENROUTER_API_KEY belum diatur.');
  }

  const imageContents = images.map(img => ({
    type: 'image_url',
    image_url: { url: `data:${img.mimeType || 'image/jpeg'};base64,${img.base64}` }
  }));

  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${process.env.OPENROUTER_API_KEY}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://smartgrade-app.vercel.app',
      'X-Title': 'SmartGrade Koreksi Ulangan'
    },
    body: JSON.stringify({
      model: 'google/gemma-3-27b-it:free',
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: prompt }, ...imageContents]
        }
      ],
      temperature: 0.1
    })
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`OpenRouter HTTP ${response.status}: ${errText}`);
  }

  const json = await response.json();
  let rawContent = json.choices?.[0]?.message?.content || '';
  rawContent = rawContent.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  return JSON.parse(rawContent);
}

// ENDPOINT 1: Simpan / Ambil Kunci Jawaban Ujian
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

// ENDPOINT 2: Koreksi Foto Multi-Halaman (Gemini Utama -> OpenRouter Fallback)
app.post('/api/grade', async (req, res) => {
  try {
    const { images, pgKeys, essayRubrics } = req.body;
    if (!images || !Array.isArray(images) || images.length === 0) {
      return res.status(400).json({ error: 'Minimal 1 gambar lembar jawaban wajib diunggah.' });
    }

    const prompt = `
Anda adalah sistem korektor ujian sekolah otomatis yang sangat teliti.
Gambar yang dilampirkan adalah ${images.length} halaman berurutan milik SATU siswa yang sama. Gabungkan informasi dari seluruh halaman tersebut.
Tugas Anda:
1. Baca identitas siswa (nama dan kelas) yang tertulis di lembar jawaban.
2. Deteksi jawaban Pilihan Ganda (A/B/C/D/E) yang disilang/dilingkari siswa untuk nomor 1 sampai ${Object.keys(pgKeys).length} di seluruh halaman. Jika kosong atau ragu, isi "-".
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

    let aiResult;
    let providerUsed = 'Gemini (gemini-2.5-flash)';

    try {
      aiResult = await gradeWithGemini(images, prompt);
    } catch (geminiErr) {
      console.warn('Gemini gagal/kuota habis, beralih ke OpenRouter:', geminiErr.message);
      aiResult = await gradeWithOpenRouter(images, prompt);
      providerUsed = 'OpenRouter Fallback (gemma-3-27b-it:free)';
    }

    res.json({
      success: true,
      provider: providerUsed,
      data: aiResult
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Gagal memproses gambar dengan AI: ' + err.message });
  }
});

// ENDPOINT 3: Simpan Hasil Nilai & Ambil Rekap Kelas
app.post('/api/results', async (req, res) => {
  try {
    const { examId, studentName, studentClass, pgCorrect, pgTotal, pgScore, essayScore, finalScore, status, detail } = req.body;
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

if (!process.env.VERCEL) {
  initDB().then(() => {
    app.listen(PORT, () => console.log(`Server berjalan di http://localhost:${PORT}`));
  });
}

export default app;