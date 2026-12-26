import "./styles/main.css";
import { ClinicAudio } from "./audio/ClinicAudio";
import { evaluateCase, generateShift, todaySeed } from "./cases/CaseGenerator";
import { MouthScene } from "./scene/MouthScene";
import {
  AnesthesiaSolution,
  AnesthesiaTechnique,
  CameraPresetId,
  CaseMetrics,
  DentalCase,
  DiagnosisId,
  StageId,
  ToolId,
} from "./types";

const STAGES: Array<{ id: StageId; label: string }> = [
  { id: "exam", label: "1. Muayene" },
  { id: "anesthesia", label: "2. Anestezi" },
  { id: "excavation", label: "3. Ekskavasyon" },
  { id: "closure", label: "4. Kapanış" },
  { id: "grade", label: "5. Damga" },
];

const app = document.getElementById("app")!;
app.innerHTML = `
  <div id="canvas-host"></div>

  <div id="start-overlay" class="start-overlay">
    <div class="start-card">
      <div class="brand-pill">🦷 STAJYER NÖBETİ · 3D OPTİK TARAMA</div>
      <h1>Dental Shift</h1>
      <p>Gerçek 3D klinik diş taraması üzerinde tanı koy, anestezi ve Rubber Dam uygula, 3D kaviteyi katman katman oyarak tedavi et ve hoca damgasını kap!</p>
      <div class="start-actions">
        <button id="btn-start-shift" class="btn btn-primary">▶ Nöbete Başla (5 Hasta)</button>
        <button id="btn-start-daily" class="btn">📅 Günün Nöbeti (#${todaySeed()})</button>
      </div>
      <div class="credit-line">
        3D tarama: Beomjin Kim (<a href="https://sketchfab.com/3d-models/full-mouth-wax-up-3ba831c4a6d842628defd43f5d957038" target="_blank" rel="noreferrer">Full mouth wax-up, CC-BY-4.0</a>)
      </div>
    </div>
  </div>

  <div id="hud" class="hud hidden">
    <div class="panel top-strip">
      <div id="stage-pills" class="stage-pills"></div>
      <div class="top-stats">
        <span id="stat-case" class="stat-chip">Hasta 1/5</span>
        <span id="stat-combo" class="stat-chip combo">🔥 x1</span>
        <span id="stat-score" class="stat-chip">0 p</span>
        <span id="stat-timer" class="stat-chip">00:00</span>
        <button id="btn-mute" class="cam-pill" title="Ses">🔊</button>
      </div>
    </div>

    <div id="left-rail" class="panel left-rail"></div>

    <div class="center-top">
      <div id="toast" class="toast">Hastayı incele ve periapikal röntgene dokunarak büyüt.</div>
      <div id="meters" class="meters"></div>
    </div>

    <div class="center-bottom">
      <button class="cam-pill active" data-cam="buccal">Ağız İçi</button>
      <button class="cam-pill" data-cam="occlusal">Oklüzal</button>
      <button class="cam-pill" data-cam="proximal">Proksimal</button>
      <button class="cam-pill" data-cam="loupe">Loupe</button>
      <button id="btn-mode" class="mode-toggle">🛠 Alet Modu</button>
    </div>

    <div id="right-rail" class="panel right-rail"></div>
  </div>

  <div id="reticle" class="reticle"></div>

  <div id="xray-modal" class="modal-bg hidden">
    <div class="modal-card">
      <h3 style="margin:0 0 10px">Periapikal Röntgen</h3>
      <img id="xray-modal-img" class="xray-modal-img" alt="Periapikal Röntgen" />
      <p id="xray-modal-cap" style="font-size:12px;color:#93afc4;margin:10px 0 14px"></p>
      <button id="btn-close-xray" class="btn btn-primary" style="width:100%">Kapat</button>
    </div>
  </div>

  <div id="grade-modal" class="modal-bg hidden">
    <div class="modal-card">
      <div id="grade-stamp" class="grade-stamp">S</div>
      <h2 id="grade-title" style="margin:0 0 4px">Vaka Tamamlandı</h2>
      <div id="grade-score" style="font-size:14px;color:#38c6d9;font-weight:800"></div>
      <ul id="grade-notes" class="note-list"></ul>
      <button id="btn-next-case" class="btn btn-primary" style="width:100%">Sıradaki Hasta →</button>
    </div>
  </div>
`;

const audio = new ClinicAudio();
const canvasHost = document.getElementById("canvas-host")!;
const mouth = new MouthScene(canvasHost);

let shiftCases: DentalCase[] = [];
let caseIdx = 0;
let activeCase: DentalCase | null = null;
let stage: StageId = "exam";
let activeTool: ToolId = "explorer";
let activeCam: CameraPresetId = "buccal";
let toolMode = true; // false = Orbit/Camera drag mode
let pointerDown = false;
let pointerX = 0;
let pointerY = 0;
let pointerIsTouch = false;

let combo = 0;
let totalScore = 0;
let caseStartMs = 0;
let examDone = { cold: false, perc: false, explorer: false };
let chosenDiagnosis: DiagnosisId | null = null;
let chosenTech: AnesthesiaTechnique = "none";
let chosenSol: AnesthesiaSolution = "none";
let rubberDamPlaced = false;
let painEvents = 0;
let toastTimer = 0;
let lastFrameMs = performance.now();

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function showToast(msg: string, tone: "normal" | "warn" | "danger" = "normal"): void {
  const el = $("toast");
  el.textContent = msg;
  el.className = "toast" + (tone === "normal" ? "" : ` ${tone}`);
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.className = "toast";
  }, 3600);
}

function updateTopBar(): void {
  const pills = $("stage-pills");
  const curIdx = STAGES.findIndex((s) => s.id === stage);
  pills.innerHTML = STAGES.map(
    (s, i) => `<span class="stage-pill ${i === curIdx ? "active" : i < curIdx ? "done" : ""}">${s.label}</span>`
  ).join("");
  $("stat-case").textContent = `Hasta ${caseIdx + 1}/${shiftCases.length}`;
  $("stat-combo").textContent = `🔥 x${Math.max(1, combo)}`;
  $("stat-score").textContent = `${totalScore} p`;
}

function renderLeftRail(): void {
  if (!activeCase) return;
  const c = activeCase;
  $("left-rail").innerHTML = `
    <div>
      <h3 class="patient-name">${c.patientName}, ${c.age}</h3>
      <div class="patient-meta">${c.toothLabel} · ${c.blackClass}</div>
      <p class="complaint">"${c.chiefComplaint}"</p>
      ${c.systemicAlert ? `<div class="alert-badge">⚠ ${c.systemicAlert}</div>` : ""}
    </div>
    <button type="button" id="xray-thumb" class="xray-box" title="Büyütmek için dokun" aria-label="Periapikal röntgeni büyüt">
      <img src="${c.radiographPath}" alt="Röntgen" />
      <span class="xray-tag">🔍 ${c.fdi}</span>
    </button>
    <div class="diag-findings">
      <div class="finding"><strong>Soğuk Testi</strong>${examDone.cold ? c.coldResponse : "— Henüz yapılmadı"}</div>
      <div class="finding"><strong>Perküsyon</strong>${examDone.perc ? c.percussionResponse : "— Henüz yapılmadı"}</div>
      <div class="finding"><strong>Sond Muayenesi</strong>${examDone.explorer ? c.explorerFinding : "— Henüz yapılmadı"}</div>
    </div>
  `;
  $("xray-thumb").addEventListener("click", () => {
    ($("xray-modal-img") as HTMLImageElement).src = c.radiographPath;
    $("xray-modal-cap").textContent = `${c.toothLabel} — Beer-Lambert fiziksel periapikal projeksiyon`;
    $("xray-modal").classList.remove("hidden");
  });
}

function renderRightRail(): void {
  if (!activeCase) return;
  const c = activeCase;
  const rr = $("right-rail");

  if (stage === "exam") {
    rr.innerHTML = `
      <div class="dock-title">Muayene Aletleri</div>
      <button class="tool-btn ${examDone.cold ? "done" : ""}" data-exam="cold">
        <span class="t-name">❄ Soğuk Testi</span>
        <span class="t-sub">Pulpa vitalite tepkisi</span>
      </button>
      <button class="tool-btn ${examDone.perc ? "done" : ""}" data-exam="perc">
        <span class="t-name">🔨 Perküsyon</span>
        <span class="t-sub">Apikal hassasiyet</span>
      </button>
      <button class="tool-btn ${examDone.explorer ? "done" : ""}" data-exam="explorer">
        <span class="t-name">🪡 Dental Sond</span>
        <span class="t-sub">Fissür & yumuşaklık</span>
      </button>
      <div class="dock-title" style="margin-top:6px">Tanı Seçimi</div>
      <div class="choice-group">
        <button class="btn" data-dx="sound_monitor">Sağlam · Takip</button>
        <button class="btn" data-dx="reversible_pulpitis">Reversible Pulpitis</button>
        <button class="btn" data-dx="irreversible_pulpitis">Irreversible Pulpitis</button>
        <button class="btn" data-dx="necrotic_apical_periodontitis">Nekrotik / Apikal Lez.</button>
      </div>
    `;
    rr.querySelectorAll<HTMLButtonElement>("[data-exam]").forEach((btn) => {
      btn.addEventListener("click", () => {
        audio.unlock();
        const k = btn.dataset.exam as "cold" | "perc" | "explorer";
        examDone[k] = true;
        if (k === "cold") {
          audio.playColdSpray();
          showToast(`Soğuk: ${c.coldResponse}`);
        } else if (k === "perc") {
          audio.playPercussion(c.hasPeriapicalLesion);
          showToast(`Perküsyon: ${c.percussionResponse}`);
        } else {
          audio.playTap();
          showToast(`Sond: ${c.explorerFinding}`);
        }
        renderLeftRail();
        renderRightRail();
      });
    });
    rr.querySelectorAll<HTMLButtonElement>("[data-dx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        audio.unlock();
        chosenDiagnosis = btn.dataset.dx as DiagnosisId;
        if (chosenDiagnosis === "sound_monitor") {
          // Allow instant finish on sound monitor diagnosis!
          finishCase();
          return;
        }
        audio.playTap();
        stage = "anesthesia";
        showToast(
          c.requiresPlainAnesthetic
            ? "⚠ Sistemik uyarıyı kontrol et ve uygun anestezi + Rubber Dam seç!"
            : "Anestezi tekniği, solüsyon ve Rubber Dam uygula.",
          c.requiresPlainAnesthetic ? "warn" : "normal"
        );
        updateTopBar();
        renderRightRail();
      });
    });
    return;
  }

  if (stage === "anesthesia") {
    rr.innerHTML = `
      <div class="dock-title">Anestezi Tekniği</div>
      <div class="choice-group">
        <button class="tool-btn ${chosenTech === "infiltration" ? "active" : ""}" data-tech="infiltration">
          <span class="t-name">İnfiltrasyon</span><span class="t-sub">Üst çene / lokal</span>
        </button>
        <button class="tool-btn ${chosenTech === "ianb" ? "active" : ""}" data-tech="ianb">
          <span class="t-name">Mandibular Blok (IANB)</span><span class="t-sub">Alt molar (46)</span>
        </button>
      </div>
      <div class="dock-title" style="margin-top:4px">Solüsyon</div>
      <div class="choice-group">
        <button class="tool-btn ${chosenSol === "epinephrine" ? "active" : ""}" data-sol="epinephrine">
          <span class="t-name">Adrenalinli (1:100k)</span><span class="t-sub">Uzun süreli etki</span>
        </button>
        <button class="tool-btn ${chosenSol === "plain" ? "active" : ""}" data-sol="plain">
          <span class="t-name">Adrenalinsiz (Plain)</span><span class="t-sub">Hipertansiyon dostu</span>
        </button>
      </div>
      <button id="btn-dam" class="btn ${rubberDamPlaced ? "btn-ok" : ""}" style="margin-top:6px">
        ${rubberDamPlaced ? "✓ Rubber Dam Takıldı" : "🛡 Rubber Dam Tak"}
      </button>
      <button id="btn-go-drill" class="btn btn-primary" style="margin-top:auto">Müdahaleye Başla →</button>
    `;
    rr.querySelectorAll<HTMLButtonElement>("[data-tech]").forEach((b) =>
      b.addEventListener("click", () => {
        chosenTech = b.dataset.tech as AnesthesiaTechnique;
        audio.playTap();
        renderRightRail();
      })
    );
    rr.querySelectorAll<HTMLButtonElement>("[data-sol]").forEach((b) =>
      b.addEventListener("click", () => {
        chosenSol = b.dataset.sol as AnesthesiaSolution;
        audio.playTap();
        renderRightRail();
      })
    );
    $("btn-dam").addEventListener("click", () => {
      rubberDamPlaced = !rubberDamPlaced;
      mouth.setRubberDamVisible(rubberDamPlaced);
      audio.playClampClick();
      showToast(rubberDamPlaced ? "Rubber Dam ve klips yerleştirildi." : "Rubber Dam çıkarıldı.");
      renderRightRail();
    });
    $("btn-go-drill").addEventListener("click", () => {
      stage = "excavation";
      activeTool = "fissure_bur";
      toolMode = true;
      updateModeButton();
      mouth.setCameraPreset("occlusal");
      updateCamPills("occlusal");
      showToast("Kavite aç: Alet Modu aktif! Dişin üstünde sürükleyerek 3D çürüğü temizle.");
      updateTopBar();
      renderRightRail();
      updateMeters();
    });
    return;
  }

  if (stage === "excavation") {
    const st = mouth.cavity.getStats();
    rr.innerHTML = `
      <div class="dock-title">3D Ekskavasyon</div>
      <button class="tool-btn ${activeTool === "fissure_bur" ? "active" : ""}" data-tool="fissure_bur">
        <span class="t-name">💨 Elmas Fissür</span><span class="t-sub">Aeratör · Mine için hızlı</span>
      </button>
      <button class="tool-btn ${activeTool === "round_bur" ? "active" : ""}" data-tool="round_bur">
        <span class="t-name">⚙ Çelik Rond</span><span class="t-sub">Angldruva · Derin güvenli</span>
      </button>
      <button class="tool-btn ${st.dyeApplied ? "done" : ""}" id="btn-dye">
        <span class="t-name">🟣 Çürük Boyası</span><span class="t-sub">Kalan enfekteyi vurgula</span>
      </button>
      ${
        st.pulpExposed && !c.requiresEndo
          ? `<button id="btn-mta" class="btn ${st.mtaCapped ? "btn-ok" : "btn-danger"}">${st.mtaCapped ? "✓ MTA Kuafaj Tamam" : "🩸 MTA Direkt Kuafaj"}</button>`
          : ""
      }
      <button id="btn-go-closure" class="btn btn-primary" style="margin-top:auto">
        ${c.requiresEndo ? "Endodontiye Geç →" : "Kapanışa Geç →"}
      </button>
    `;
    rr.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((b) =>
      b.addEventListener("click", () => {
        activeTool = b.dataset.tool as ToolId;
        toolMode = true;
        updateModeButton();
        audio.playTap();
        renderRightRail();
      })
    );
    $("btn-dye").addEventListener("click", () => {
      mouth.cavity.applyCariesDye();
      audio.playTap();
      showToast("Çürük boyası sürüldü: pembe/magenta alanlar enfekte dentin!", "warn");
      renderRightRail();
    });
    const mtaBtn = document.getElementById("btn-mta");
    if (mtaBtn) {
      mtaBtn.addEventListener("click", () => {
        mouth.cavity.applyMTACap();
        audio.playStamp(true);
        showToast("MTA direkt kuafaj uygulandı! Pulpa korundu.");
        renderRightRail();
      });
    }
    $("btn-go-closure").addEventListener("click", () => {
      audio.stopAll();
      stage = "closure";
      activeTool = c.requiresEndo ? "endo_kfile" : "etch_bond";
      toolMode = true;
      updateModeButton();
      showToast(
        c.requiresEndo
          ? `K-File ile ${c.canalNames.join(", ")} kanal ağızlarını bul ve 0.0 mm apex'e in!`
          : "Asit-Bond → Kompozit → Mavi LED Işık → Artikülasyon Kağıdı."
      );
      updateTopBar();
      renderRightRail();
      updateMeters();
    });
    return;
  }

  if (stage === "closure") {
    if (c.requiresEndo) {
      rr.innerHTML = `
        <div class="dock-title">Endodonti Kapanış</div>
        <button class="tool-btn ${activeTool === "endo_kfile" ? "active" : ""}" data-tool="endo_kfile">
          <span class="t-name">📏 K-File #25</span><span class="t-sub">Kanallar: ${c.canalNames.join(", ")}</span>
        </button>
        <button class="tool-btn ${activeTool === "round_bur" ? "active" : ""}" data-tool="round_bur">
          <span class="t-name">⚙ Giriş Genişlet</span><span class="t-sub">Gerekirse tavanı aç</span>
        </button>
        <button id="btn-finish-case" class="btn btn-ok" style="margin-top:auto">✓ Tedaviyi Bitir</button>
      `;
    } else {
      rr.innerHTML = `
        <div class="dock-title">Restoratif Kapanış</div>
        <button class="tool-btn ${activeTool === "etch_bond" ? "active" : ""}" data-tool="etch_bond">
          <span class="t-name">💧 Asit & Bond</span><span class="t-sub">Mavi jel + parlak adezyon</span>
        </button>
        <button class="tool-btn ${activeTool === "composite" ? "active" : ""}" data-tool="composite">
          <span class="t-name">🦷 Kompozit A2</span><span class="t-sub">3D kaviteyi doldur</span>
        </button>
        <button class="tool-btn ${activeTool === "curing_light" ? "active" : ""}" data-tool="curing_light">
          <span class="t-name">🔵 Mavi LED Işık</span><span class="t-sub">Polimerizasyon</span>
        </button>
        <button class="tool-btn ${activeTool === "articulating_paper" ? "active" : ""}" data-tool="articulating_paper">
          <span class="t-name">🟦 Artikülasyon Kağıdı</span><span class="t-sub">Yükseklik kontrolü</span>
        </button>
        <button id="btn-finish-case" class="btn btn-ok" style="margin-top:auto">✓ Tedaviyi Bitir</button>
      `;
    }
    rr.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((b) =>
      b.addEventListener("click", () => {
        activeTool = b.dataset.tool as ToolId;
        toolMode = true;
        updateModeButton();
        audio.playTap();
        renderRightRail();
      })
    );
    $("btn-finish-case").addEventListener("click", finishCase);
  }
}

function updateMeters(): void {
  if (!activeCase || stage === "exam" || stage === "anesthesia") {
    $("meters").innerHTML = "";
    return;
  }
  const st = mouth.cavity.getStats();
  if (stage === "excavation") {
    const cleanPct = Math.round(Math.max(0, 100 - st.cariesRemainingPct));
    const dangerCol = st.pulpExposed ? "#ff5b6e" : st.maxDepthPct > 68 ? "#ffb648" : "#38e09c";
    $("meters").innerHTML = `
      <div class="meter">Temizlik %${cleanPct}<div class="meter-bar"><span style="width:${cleanPct}%;background:#38e09c"></span></div></div>
      <div class="meter">Derinlik %${st.maxDepthPct}<div class="meter-bar"><span style="width:${st.maxDepthPct}%;background:${dangerCol}"></span></div></div>
    `;
  } else if (stage === "closure") {
    if (activeCase.requiresEndo) {
      $("meters").innerHTML = `
        <div class="meter">Kanallar ${st.canalsFound}/${st.canalsTotal}</div>
        <div class="meter">Apex Locator: <span style="color:${Math.abs(st.apexDepthMm) < 0.25 ? "#38e09c" : "#ffb648"}">${st.apexDepthMm > 0 ? "+" : ""}${st.apexDepthMm} mm</span></div>
      `;
    } else {
      $("meters").innerHTML = `
        <div class="meter">Dolgu %${Math.round(st.compositeFilledPct)}<div class="meter-bar"><span style="width:${st.compositeFilledPct}%"></span></div></div>
        <div class="meter">Işık %${Math.round(st.curedPct)}<div class="meter-bar"><span style="width:${st.curedPct}%;background:#4a9cff"></span></div></div>
      `;
    }
  }
}

function updateModeButton(): void {
  const b = $("btn-mode");
  if (toolMode) {
    b.className = "mode-toggle";
    b.textContent = "🛠 Alet Modu";
    mouth.controls.enabled = false;
  } else {
    b.className = "mode-toggle orbit";
    b.textContent = "🎥 Kamera Modu";
    mouth.controls.enabled = true;
    mouth.cavity.resetStroke();
    mouth.setCutting(false);
    mouth.hideTool();
    audio.stopAll();
  }
}

function updateCamPills(id: CameraPresetId): void {
  activeCam = id;
  document.querySelectorAll<HTMLButtonElement>("[data-cam]").forEach((el) => {
    el.classList.toggle("active", el.dataset.cam === id);
  });
}

function loadCase(idx: number): void {
  caseIdx = idx;
  activeCase = shiftCases[idx];
  stage = "exam";
  activeTool = "explorer";
  examDone = { cold: false, perc: false, explorer: false };
  chosenDiagnosis = null;
  chosenTech = "none";
  chosenSol = "none";
  rubberDamPlaced = false;
  painEvents = 0;
  caseStartMs = performance.now();

  mouth.activateCase(activeCase);
  updateCamPills("buccal");
  toolMode = false; // let user freely orbit mouth during exam!
  updateModeButton();
  updateTopBar();
  renderLeftRail();
  renderRightRail();
  updateMeters();
  showToast(`Yeni hasta: ${activeCase.patientName} — Röntgeni büyüt ve muayene testlerini uygula.`);
}

function finishCase(): void {
  if (!activeCase) return;
  audio.stopAll();
  const c = activeCase;
  const st = mouth.cavity.getStats();
  const elapsedSec = (performance.now() - caseStartMs) / 1000;
  const anesthesiaCorrect =
    c.correctDiagnosis === "sound_monitor" ||
    ((!c.requiresIANB || chosenTech === "ianb") &&
      (c.requiresPlainAnesthetic ? chosenSol === "plain" : chosenSol !== "none") &&
      chosenTech !== "none");

  const metrics: CaseMetrics = {
    diagnosisCorrect: chosenDiagnosis === c.correctDiagnosis,
    anesthesiaCorrect,
    rubberDamPlaced,
    cariesRemainingPct: st.cariesRemainingPct,
    soundRemovedPct: st.soundRemovedPct,
    pulpExposed: st.pulpExposed,
    mtaCapped: st.mtaCapped,
    compositeFilledPct: st.compositeFilledPct,
    curedPct: st.curedPct,
    occlusionChecked: st.occlusionChecked,
    canalsFound: st.canalsFound,
    canalsTotal: st.canalsTotal,
    apexHitAccuracy: st.apexHitAccuracy,
    painEvents,
    elapsedSec,
    unnecessaryDrillingPct: st.unnecessaryDrillingPct,
  };

  const ev = evaluateCase(c, metrics);
  if (ev.comboDelta > 0) combo += ev.comboDelta;
  else if (ev.comboDelta < 0) combo = 0;
  const earned = Math.round(ev.score * (1 + Math.min(combo, 5) * 0.1));
  totalScore += earned;

  audio.playStamp(ev.grade !== "F" && ev.grade !== "C");

  const stamp = $("grade-stamp");
  stamp.textContent = ev.grade;
  stamp.className = `grade-stamp grade-${ev.grade}`;
  $("grade-title").textContent = `${c.patientName} — Hoca Notu`;
  $("grade-score").textContent = `Puan: ${ev.score}/100 (+${earned} · Seri x${Math.max(1, combo)})`;
  $("grade-notes").innerHTML = ev.notes.map((n) => `<li>• ${n}</li>`).join("");
  $("btn-next-case").textContent = caseIdx + 1 < shiftCases.length ? "Sıradaki Hasta →" : "Nöbet Özeti · Yeni Nöbet";
  $("grade-modal").classList.remove("hidden");
  updateTopBar();
}

function startShift(daily: boolean): void {
  audio.unlock();
  audio.playTap();
  shiftCases = generateShift(daily);
  combo = 0;
  totalScore = 0;
  $("start-overlay").style.display = "none";
  $("hud").classList.remove("hidden");
  loadCase(0);
}

// Wire buttons
$("btn-start-shift").addEventListener("click", () => startShift(false));
$("btn-start-daily").addEventListener("click", () => startShift(true));
$("btn-close-xray").addEventListener("click", () => $("xray-modal").classList.add("hidden"));
$("btn-mute").addEventListener("click", () => {
  const m = !audio.isMuted();
  audio.setMuted(m);
  $("btn-mute").textContent = m ? "🔇" : "🔊";
});
$("btn-mode").addEventListener("click", () => {
  toolMode = !toolMode;
  updateModeButton();
});
document.querySelectorAll<HTMLButtonElement>("[data-cam]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const id = btn.dataset.cam as CameraPresetId;
    mouth.setCameraPreset(id);
    updateCamPills(id);
  });
});
$("btn-next-case").addEventListener("click", () => {
  $("grade-modal").classList.add("hidden");
  if (caseIdx + 1 < shiftCases.length) {
    loadCase(caseIdx + 1);
  } else {
    showToast(`Nöbet bitti! Toplam skor: ${totalScore} p`, "normal");
    startShift(false);
  }
});

// Touch-offset ergonomic surgical pointer interaction
const reticle = $("reticle");
const dom = mouth.renderer.domElement;

dom.addEventListener("pointerdown", (e) => {
  if (!toolMode || stage === "exam" || stage === "anesthesia") return;
  if (e.button === 2) return;
  audio.unlock();
  pointerDown = true;
  mouth.setCutting(true);
  mouth.cavity.resetStroke();
  pointerIsTouch = e.pointerType === "touch";
  pointerX = e.clientX;
  pointerY = e.clientY - (pointerIsTouch ? 48 : 0);
  reticle.style.display = "block";
  reticle.style.left = `${pointerX}px`;
  reticle.style.top = `${pointerY}px`;
});

window.addEventListener("pointermove", (e) => {
  if (!pointerDown) return;
  pointerIsTouch = e.pointerType === "touch";
  pointerX = e.clientX;
  pointerY = e.clientY - (pointerIsTouch ? 48 : 0);
  reticle.style.left = `${pointerX}px`;
  reticle.style.top = `${pointerY}px`;
});

const endPointerStroke = () => {
  pointerDown = false;
  mouth.cavity.resetStroke();
  mouth.setCutting(false);
  reticle.style.display = "none";
  mouth.hideTool();
  audio.stopAll();
};
window.addEventListener("pointerup", endPointerStroke);
window.addEventListener("pointercancel", endPointerStroke);

// Game loop for active tool sculpting, timers, audio feedback
function gameTick(): void {
  requestAnimationFrame(gameTick);
  const now = performance.now();
  const dt = Math.min(0.05, (now - lastFrameMs) / 1000);
  lastFrameMs = now;

  if (activeCase && $("start-overlay").style.display === "none") {
    const sec = Math.floor((now - caseStartMs) / 1000);
    $("stat-timer").textContent = `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;

    if (pointerDown && toolMode && (stage === "excavation" || stage === "closure")) {
      const anesOk =
        (!activeCase.requiresIANB || chosenTech === "ianb") &&
        (activeCase.requiresPlainAnesthetic ? chosenSol === "plain" : chosenSol !== "none") &&
        chosenTech !== "none";
      const { result } = mouth.applyToolAtClientPoint(pointerX, pointerY, activeTool, dt, anesOk);
      if (result.hit) {
        if (activeTool === "fissure_bur" || activeTool === "round_bur") {
          audio.updateDrill(true, activeTool === "fissure_bur", result.resistance);
        } else if (activeTool === "curing_light") {
          audio.playCureBeep();
        } else if (activeTool === "endo_kfile" && result.apexRatio !== null) {
          audio.playApexBeep(result.apexRatio);
        }
        if (result.nearPulp && !activeCase.requiresEndo) {
          audio.playHeartbeat(0.8);
        }
        if (result.pulpJustExposed) {
          audio.playPainAlert();
          mouth.triggerPainWince();
          showToast("⚠ PULPA PERFORASYONU! Sağdan hemen MTA Direkt Kuafaj uygula!", "danger");
          renderRightRail();
        }
        if (result.painTriggered) {
          painEvents++;
          audio.playPainAlert();
          mouth.triggerPainWince();
          showToast("Hasta irkildi! Anestezi eksik veya hatalı.", "warn");
        }
        if (result.canalJustFound) {
          audio.playStamp(true);
          showToast(`Kanal ağzı bulundu: ${result.canalJustFound}!`);
        }
        updateMeters();
      } else {
        audio.updateDrill(false, true, 0);
      }
    }
  }
}

void mouth.loadAssets().then(() => {
  showToast("3D klinik ağız taraması hazır.");
  gameTick();
});
