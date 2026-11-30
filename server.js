import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import fs from 'fs';
import { createClient } from '@libsql/client';
import { GoogleGenAI } from '@google/genai';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: '15mb' })); // Mendukung upload foto resolusi tinggi (Base64)
app.use(express.static('public'));

// Inisialisasi Database (SQLite / Turso)
const db = createClient({
  url: process.env.DATABASE_URL || 'file:local_ulangan.db',
  authToken: process.env.DATABASE_AUTH_TOKEN || undefined,
});

// Inisialisasi Gemini AI SDK
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

// Jalankan migrasi tabel otomatis saat server menyala
async function initDB() {
  const schema = fs.readFileSync('./schema.sql', 'utf8');
  const statements = schema.split(';').map(s => s.trim()).filter(Boolean);
  for (const stmt of statements) {
    await db.execute(stmt);
  }
  console.log('Database siap digunakan.');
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

// ENDPOINT 2: Koreksi Foto Lembar Jawaban Menggunakan AI Vision
app.post('/api/grade', async (req, res) => {
  try {
    const { imageBase64, mimeType, pgKeys, essayRubrics } = req.body;

    if (!imageBase64) {
      return res.status(400).json({ error: 'Gambar lembar jawaban wajib diunggah.' });
    }

    const prompt = `
Anda adalah sistem korektor ujian sekolah otomatis yang sangat teliti.
Tugas Anda:
1. Baca identitas siswa (nama dan kelas) jika tertulis di lembar jawaban.
2. Deteksi jawaban Pilihan Ganda (A/B/C/D/E) yang disilang/dilingkari siswa untuk nomor 1 sampai ${Object.keys(pgKeys).length}. Jika kosong atau ragu, isi "-".
3. Lakukan OCR tulisan tangan untuk setiap jawaban Esai siswa, lalu berikan skor (0 sampai maxScore) dan alasan penilaian singkat berdasarkan rubrik berikut:
${JSON.stringify(essayRubrics, null, 2)}

Kembalikan HANYA JSON valid dengan format persis seperti ini:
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

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: [
        { inlineData: { data: imageBase64, mimeType: mimeType || 'image/jpeg' } },
        prompt
      ],
      config: { responseMimeType: 'application/json' }
    });

    const aiResult = JSON.parse(response.text);
    res.json({ success: true, data: aiResult });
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

initDB().then(() => {
  app.listen(PORT, () => console.log(`Server berjalan di http://localhost:${PORT}`));
});