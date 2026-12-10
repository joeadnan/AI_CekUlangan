// Helper aman untuk mem-parsing respons API (mencegah error Unexpected token '<')
async function safeFetchJson(url, options = {}) {
  const res = await fetch(url, options);
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    const rawText = await res.text();
    throw new Error(`Server mengembalikan respons non-JSON (HTTP ${res.status}). Cek log Vercel atau konfigurasi API.`);
  }
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `HTTP Error ${res.status}`);
  }
  return data;
}

const state = {
  examId: null,
  pgKeys: {},
  essayRubrics: [],
  images: [],
  lastGradingDetail: null,
  recapList: []
};

// Navigasi Tab
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(btn.dataset.tab).classList.add('active');
    if (btn.dataset.tab === 'tab-recap') loadRecap();
  });
});

// Render Pilihan Ganda Builder
function renderPgBuilder(count) {
  const container = document.getElementById('pg-key-list');
  container.innerHTML = '';
  for (let i = 1; i <= count; i++) {
    const val = state.pgKeys[i] || 'A';
    state.pgKeys[i] = val;
    const div = document.createElement('div');
    div.className = 'pg-item';
    div.innerHTML = `
      <span>${i}.</span>
      <select data-no="${i}" class="pg-select">
        ${['A', 'B', 'C', 'D', 'E'].map(opt => `<option value="${opt}" ${val === opt ? 'selected' : ''}>${opt}</option>`).join('')}
      </select>
    `;
    container.appendChild(div);
  }
  document.querySelectorAll('.pg-select').forEach(sel => {
    sel.addEventListener('change', e => {
      state.pgKeys[e.target.dataset.no] = e.target.value;
    });
  });
}

// Render Rubrik Esai Builder
function renderEssayRubrics() {
  const container = document.getElementById('essay-rubric-list');
  container.innerHTML = '';
  state.essayRubrics.forEach((item, idx) => {
    const div = document.createElement('div');
    div.className = 'rubric-box';
    div.innerHTML = `
      <div class="card-header">
        <strong>Soal Esai #${idx + 1}</strong>
        <button class="btn btn-danger" onclick="removeEssay(${idx})">Hapus</button>
      </div>
      <div class="form-group">
        <label>Pertanyaan / Kata Kunci Soal</label>
        <input type="text" value="${item.question}" onchange="updateEssay(${idx}, 'question', this.value)" />
      </div>
      <div class="form-group">
        <label>Kunci Jawaban / Rubrik Penilaian</label>
        <textarea rows="2" onchange="updateEssay(${idx}, 'rubric', this.value)">${item.rubric}</textarea>
      </div>
      <div class="form-group">
        <label>Skor Maksimal</label>
        <input type="number" value="${item.maxScore}" min="1" onchange="updateEssay(${idx}, 'maxScore', Number(this.value))" />
      </div>
    `;
    container.appendChild(div);
  });
}

window.updateEssay = (idx, field, val) => { state.essayRubrics[idx][field] = val; };
window.removeEssay = (idx) => { state.essayRubrics.splice(idx, 1); renderEssayRubrics(); };

document.getElementById('btn-generate-pg').addEventListener('click', () => {
  const count = Number(document.getElementById('pg-count').value) || 10;
  const newKeys = {};
  for (let i = 1; i <= count; i++) newKeys[i] = state.pgKeys[i] || 'A';
  state.pgKeys = newKeys;
  renderPgBuilder(count);
});

document.getElementById('btn-add-essay').addEventListener('click', () => {
  state.essayRubrics.push({
    no: state.essayRubrics.length + 1,
    question: '',
    rubric: '',
    maxScore: 10
  });
  renderEssayRubrics();
});

// Muat Contoh Data
document.getElementById('btn-load-sample').addEventListener('click', () => {
  document.getElementById('exam-title').value = 'UH Fotosintesis & Ekosistem';
  document.getElementById('exam-subject').value = 'IPA Terpadu';
  document.getElementById('pg-count').value = 5;
  state.pgKeys = { 1: 'B', 2: 'A', 3: 'D', 4: 'C', 5: 'A' };
  state.essayRubrics = [
    { no: 1, question: 'Jelaskan proses fotosintesis pada tumbuhan!', rubric: 'Menyebutkan bahan (CO2 + air), bantuan cahaya matahari & klorofil, serta hasil (glukosa + oksigen).', maxScore: 10 },
    { no: 2, question: 'Apa dampak penebangan hutan liar terhadap rantai makanan?', rubric: 'Menjelaskan hilangnya produsen/habitat yang menyebabkan kepunahan konsumen di atasnya.', maxScore: 10 }
  ];
  renderPgBuilder(5);
  renderEssayRubrics();
});

// Simpan Kunci & Rubrik ke Backend Database
document.getElementById('btn-save-exam').addEventListener('click', async () => {
  const btn = document.getElementById('btn-save-exam');
  btn.disabled = true;
  btn.textContent = 'Menyimpan...';

  try {
    const payload = {
      title: document.getElementById('exam-title').value,
      subject: document.getElementById('exam-subject').value,
      pgWeight: Number(document.getElementById('weight-pg').value),
      essayWeight: Number(document.getElementById('weight-essay').value),
      kkm: Number(document.getElementById('exam-kkm').value),
      pgKeys: state.pgKeys,
      essayRubrics: state.essayRubrics.map((r, i) => ({ ...r, no: i + 1 }))
    };

    const data = await safeFetchJson('/api/exams', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (data.success) {
      state.examId = data.examId;
      alert('Kunci jawaban & rubrik berhasil disimpan ke database!');
    } else {
      alert('Gagal menyimpan: ' + (data.error || 'Terjadi kesalahan'));
    }
  } catch (err) {
    alert('Error koneksi: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Simpan Kunci & Rubrik ke Database';
  }
});

// Helper Kompresi Gambar Otomatis
function compressImageFile(file, maxDimension = 1080, quality = 0.80) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = event => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDimension || height > maxDimension) {
          if (width > height) {
            height = Math.round((height * maxDimension) / width);
            width = maxDimension;
          } else {
            width = Math.round((width * maxDimension) / height);
            height = maxDimension;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = reject;
      img.src = event.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// Render Galeri Thumbnail Multi-Halaman
function renderImagePreviews() {
  const wrapper = document.getElementById('preview-wrapper');
  const btnClear = document.getElementById('btn-clear-files');
  const btnProcess = document.getElementById('btn-process-ai');

  if (state.images.length === 0) {
    wrapper.classList.add('hidden');
    btnClear.classList.add('hidden');
    btnProcess.disabled = true;
    wrapper.innerHTML = '';
    return;
  }

  wrapper.classList.remove('hidden');
  btnClear.classList.remove('hidden');
  btnProcess.disabled = false;

  wrapper.innerHTML = state.images.map((img, idx) => `
    <div class="preview-item">
      <span class="page-badge">Hal. ${idx + 1}</span>
      <button class="remove-page-btn" onclick="removeImagePage(${idx})" title="Hapus halaman ini">×</button>
      <img src="${img.previewUrl}" alt="Halaman ${idx + 1}" />
    </div>
  `).join('');
}

window.removeImagePage = (idx) => {
  state.images.splice(idx, 1);
  renderImagePreviews();
};

// Upload & Preview Foto Multi-Halaman
const fileInput = document.getElementById('file-input');
document.getElementById('btn-pick-file').addEventListener('click', () => fileInput.click());

document.getElementById('btn-clear-files').addEventListener('click', () => {
  state.images = [];
  fileInput.value = '';
  renderImagePreviews();
  document.getElementById('ai-status').textContent = '';
});

fileInput.addEventListener('change', async e => {
  const files = Array.from(e.target.files);
  if (files.length === 0) return;

  const statusEl = document.getElementById('ai-status');
  statusEl.textContent = `Memproses ${files.length} halaman foto...`;

  try {
    for (const file of files) {
      const dataUrl = await compressImageFile(file);
      state.images.push({
        base64: dataUrl.split(',')[1],
        mimeType: 'image/jpeg',
        previewUrl: dataUrl
      });
    }
    renderImagePreviews();
    statusEl.textContent = `Total ${state.images.length} halaman siap dikoreksi. Anda bisa menambah halaman lagi jika perlu.`;
    fileInput.value = '';
  } catch (err) {
    statusEl.textContent = 'Gagal membaca gambar: ' + err.message;
  }
});

// Kirim Semua Halaman ke Backend untuk Dikoreksi AI
document.getElementById('btn-process-ai').addEventListener('click', async () => {
  const btnProcess = document.getElementById('btn-process-ai');
  const statusEl = document.getElementById('ai-status');

  btnProcess.disabled = true;
  statusEl.textContent = `Sedang memindai ${state.images.length} halaman lembar jawaban dengan AI...`;

  try {
    const json = await safeFetchJson('/api/grade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        images: state.images.map(img => ({ base64: img.base64, mimeType: img.mimeType })),
        pgKeys: state.pgKeys,
        essayRubrics: state.essayRubrics
      })
    });
    if (!json.success) {
      statusEl.textContent = 'Error: ' + json.error;
      return;
    }

    const providerLabel = json.provider ? ` menggunakan ${json.provider}` : '';
    statusEl.textContent = `Selesai mengoreksi ${state.images.length} halaman${providerLabel}!`;
    renderGradingResult(json.data);
  } catch (err) {
    statusEl.textContent = 'Gagal terhubung ke server: ' + err.message;
  } finally {
    btnProcess.disabled = false;
  }
});

function renderGradingResult(aiData) {
  document.getElementById('grading-result-box').classList.remove('hidden');
  if (aiData.detectedName) document.getElementById('student-name').value = aiData.detectedName;
  if (aiData.detectedClass) document.getElementById('student-class').value = aiData.detectedClass;

  const pgContainer = document.getElementById('detail-pg-list');
  pgContainer.innerHTML = '';
  let correctCount = 0;
  const totalPg = Object.keys(state.pgKeys).length;

  Object.entries(state.pgKeys).forEach(([no, keyAns]) => {
    const studentAns = (aiData.pgAnswers?.[no] || '-').toUpperCase();
    const isCorrect = studentAns === keyAns;
    if (isCorrect) correctCount++;
    const span = document.createElement('span');
    span.className = isCorrect ? 'badge-ok' : 'badge-no';
    span.textContent = `${no}: ${studentAns} (${isCorrect ? '✓' : 'Kunci: ' + keyAns})`;
    pgContainer.appendChild(span);
  });

  const essayContainer = document.getElementById('detail-essay-list');
  essayContainer.innerHTML = '';
  (aiData.essayResults || []).forEach((item, idx) => {
    const div = document.createElement('div');
    div.className = 'essay-eval-card';
    div.innerHTML = `
      <strong>Esai #${item.no}</strong>
      <p><small>Transkripsi Tulisan Siswa:</small> <em>"${item.studentText}"</em></p>
      <p><small>Catatan AI:</small> ${item.feedback}</p>
      <div class="inline-row" style="margin-top:8px; align-items:center;">
        <label>Skor (Maks ${item.maxScore}):</label>
        <input type="number" class="essay-score-input" data-idx="${idx}" data-max="${item.maxScore}" value="${item.score}" min="0" max="${item.maxScore}" style="width:80px;" />
      </div>
    `;
    essayContainer.appendChild(div);
  });

  state.lastGradingDetail = { correctCount, totalPg, aiData };
  recalculateTotal();

  document.querySelectorAll('.essay-score-input').forEach(inp => {
    inp.addEventListener('input', recalculateTotal);
  });
}

function recalculateTotal() {
  if (!state.lastGradingDetail) return;
  const { correctCount, totalPg } = state.lastGradingDetail;
  const pgScore = totalPg > 0 ? (correctCount / totalPg) * 100 : 0;

  let earnedEssay = 0;
  let maxEssay = 0;
  document.querySelectorAll('.essay-score-input').forEach(inp => {
    earnedEssay += Number(inp.value) || 0;
    maxEssay += Number(inp.dataset.max) || 0;
  });
  const essayScore = maxEssay > 0 ? (earnedEssay / maxEssay) * 100 : 0;

  const wPg = Number(document.getElementById('weight-pg').value) / 100;
  const wEssay = Number(document.getElementById('weight-essay').value) / 100;
  const finalScore = Number((pgScore * wPg + essayScore * wEssay).toFixed(2));

  document.getElementById('res-pg-score').textContent = pgScore.toFixed(1);
  document.getElementById('res-essay-score').textContent = essayScore.toFixed(1);
  document.getElementById('res-final-score').textContent = finalScore;

  state.lastGradingDetail.computed = { pgScore, essayScore, finalScore };
}

// Reset Form Setelah Nilai Disimpan
function resetGradingWorkspace() {
  state.images = [];
  state.lastGradingDetail = null;

  const fileInputEl = document.getElementById('file-input');
  if (fileInputEl) fileInputEl.value = '';
  renderImagePreviews();

  document.getElementById('student-name').value = '';
  document.getElementById('student-class').value = '';
  document.getElementById('detail-pg-list').innerHTML = '';
  document.getElementById('detail-essay-list').innerHTML = '';
  document.getElementById('grading-result-box').classList.add('hidden');

  document.getElementById('ai-status').textContent = 'Nilai tersimpan! Silakan unggah lembar jawaban siswa berikutnya.';
}

// Simpan Nilai Siswa ke Database & Otomatis Reset Form
document.getElementById('btn-save-result').addEventListener('click', async () => {
  if (!state.examId) {
    alert('Simpan Kunci & Rubrik pada Tab 1 terlebih dahulu!');
    return;
  }
  if (!state.lastGradingDetail) {
    alert('Belum ada hasil koreksi yang dapat disimpan.');
    return;
  }

  const btnSave = document.getElementById('btn-save-result');
  btnSave.disabled = true;
  btnSave.textContent = 'Menyimpan Nilai...';

  try {
    const { correctCount, totalPg, computed, aiData } = state.lastGradingDetail;
    const kkm = Number(document.getElementById('exam-kkm').value);

    const payload = {
      examId: state.examId,
      studentName: document.getElementById('student-name').value || 'Tanpa Nama',
      studentClass: document.getElementById('student-class').value || '-',
      pgCorrect: correctCount,
      pgTotal: totalPg,
      pgScore: computed.pgScore,
      essayScore: computed.essayScore,
      finalScore: computed.finalScore,
      status: computed.finalScore >= kkm ? 'Tuntas' : 'Remedial',
      detail: aiData
    };

    const data = await safeFetchJson('/api/results', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    if (data.success) {
      alert(`Nilai untuk ${payload.studentName} (${payload.finalScore}) berhasil disimpan!`);
      resetGradingWorkspace();
    } else {
      alert('Gagal menyimpan nilai: ' + (data.error || 'Terjadi kesalahan'));
    }
  } catch (err) {
    alert('Error koneksi saat menyimpan nilai: ' + err.message);
  } finally {
    btnSave.disabled = false;
    btnSave.textContent = 'Simpan Nilai ke Rekap Kelas';
  }
});

// Muat Tabel Rekap Nilai
async function loadRecap() {
  try {
    const rows = await safeFetchJson('/api/results');
    if (!Array.isArray(rows)) return;
    state.recapList = rows;
    const tbody = document.getElementById('recap-tbody');
    tbody.innerHTML = rows.map((r, i) => `
      <tr>
        <td>${i + 1}</td>
        <td>${r.student_name}</td>
        <td>${r.student_class}</td>
        <td>${r.pg_correct}/${r.pg_total}</td>
        <td>${Number(r.pg_score).toFixed(1)}</td>
        <td>${Number(r.essay_score).toFixed(1)}</td>
        <td><strong>${r.final_score}</strong></td>
        <td><span class="${r.status === 'Tuntas' ? 'badge-ok' : 'badge-no'}">${r.status}</span></td>
        <td><button class="btn btn-danger" onclick="deleteResult(${r.id})">Hapus</button></td>
      </tr>
    `).join('');
  } catch (err) {
    console.error('Gagal memuat rekap:', err);
  }
}

window.deleteResult = async (id) => {
  await fetch(`/api/results/${id}`, { method: 'DELETE' });
  loadRecap();
};

// Export ke CSV
document.getElementById('btn-export-csv').addEventListener('click', () => {
  const headers = ['No,Nama Siswa,Kelas,PG Benar,Nilai PG,Nilai Esai,Nilai Akhir,Status'];
  const lines = state.recapList.map((r, i) =>
    `${i + 1},"${r.student_name}","${r.student_class}",${r.pg_correct}/${r.pg_total},${r.pg_score},${r.essay_score},${r.final_score},${r.status}`
  );
  const blob = new Blob([headers.concat(lines).join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'rekap-nilai-ulangan.csv';
  a.click();
});

// Auto-Load Paket Ujian Terakhir dari Database
async function loadLatestExam() {
  try {
    const exam = await safeFetchJson('/api/exams/latest');
    if (exam && exam.id) {
      state.examId = exam.id;
      state.pgKeys = exam.pg_keys || {};
      state.essayRubrics = exam.essay_rubrics || [];

      document.getElementById('exam-title').value = exam.title;
      document.getElementById('exam-subject').value = exam.subject;
      document.getElementById('weight-pg').value = exam.pg_weight;
      document.getElementById('weight-essay').value = exam.essay_weight;
      document.getElementById('exam-kkm').value = exam.kkm;

      const pgCount = Object.keys(state.pgKeys).length || 10;
      document.getElementById('pg-count').value = pgCount;
      renderPgBuilder(pgCount);
      renderEssayRubrics();
      return;
    }
  } catch (err) {
    console.warn('Belum ada data ujian tersimpan:', err.message);
  }
  renderPgBuilder(10);
}

// Inisialisasi Awal
loadLatestExam();