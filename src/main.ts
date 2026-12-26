import "./styles/main.css";
import { ClinicAudio } from "./audio/ClinicAudio";
import { createAhmetBasaranCase, evaluateCase, generateShift, todaySeed } from "./cases/CaseGenerator";
import { MouthScene } from "./scene/MouthScene";
import {
  AnesthesiaSolution,
  AnesthesiaTechnique,
  CameraPresetId,
  CaseMetrics,
  DentalCase,
  DiagnosisId,
  LetterGrade,
  ShiftRecord,
  StageId,
  ToolId,
} from "./types";

const STAGES: Array<{ id: StageId; label: string; short: string }> = [
  { id: "exam", label: "1. Muayene & Tanı", short: "1. Muayene" },
  { id: "anesthesia", label: "2. Anestezi & Dam", short: "2. Hazırlık" },
  { id: "treatment", label: "3. Tedavi Tepsisi", short: "3. Tedavi" },
];

const app = document.getElementById("app")!;
app.innerHTML = `
  <div id="canvas-host"></div>

  <div id="start-overlay" class="start-overlay">
    <div class="start-card">
      <div class="brand-pill">🦷 POLİKLİNİK NÖBETİ</div>
      <h1>Dentist Civanım</h1>
      <p>Hastayı muayene et, tanıyı koy, tüm aletler açık tepside kendi klinik kararınla tedaviyi uygula. Nöbet sonunda Hoca Nöbet Raporu seni bekliyor!</p>
      <div class="flow-steps">
        <span>1. Muayene</span>
        <span>2. Hazırlık</span>
        <span>3. Tüm Aletler</span>
        <span>4. Nöbet Raporu</span>
      </div>
      <div class="start-actions">
        <button id="btn-start-shift" class="btn btn-primary">▶ Nöbete Başla (5 Hasta)</button>
        <button id="btn-start-daily" class="btn">📅 Günün Nöbeti (#${todaySeed()})</button>
      </div>
    </div>
  </div>

  <div id="hud" class="hud hidden">
    <div class="panel top-strip">
      <div id="stage-pills" class="stage-pills"></div>
      <div class="top-stats">
        <span id="stat-case" class="stat-chip">Hasta 1/5</span>
        <button type="button" id="btn-skip-top" class="skip-pill" title="Bu hastayı atla">⏭ Atla</button>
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
      <button id="btn-mode" class="mode-toggle">🛠 Alet Kullan</button>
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

  <div id="report-modal" class="modal-bg hidden">
    <div class="modal-card report-card">
      <div class="brand-pill" style="margin-bottom:8px">📋 NÖBET SONU DEĞERLENDİRMESİ</div>
      <div id="report-stamp" class="grade-stamp">A</div>
      <h2 style="margin:0 0 4px">Hoca Nöbet Raporu</h2>
      <div id="report-summary" class="report-summary"></div>
      <p id="report-verdict" class="report-verdict"></p>
      <div id="report-list" class="report-list"></div>
      <button id="btn-restart-shift" class="btn btn-primary" style="width:100%;margin-top:14px">▶ Yeni Nöbete Başla (5 Hasta)</button>
    </div>
  </div>
`;

const audio = new ClinicAudio();
const canvasHost = document.getElementById("canvas-host")!;
const mouth = new MouthScene(canvasHost);

let shiftCases: DentalCase[] = [];
let shiftHistory: ShiftRecord[] = [];
let caseIdx = 0;
let activeCase: DentalCase | null = null;
let stage: StageId = "exam";
let activeTool: ToolId = "explorer";
let toolMode = true;
let pointerDown = false;
let pointerX = 0;
let pointerY = 0;
let pointerIsTouch = false;

let combo = 0;
let maxCombo = 0;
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
let lastTraySig = "";
let treatmentCamInitialized = false;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function showToast(msg: string, tone: "normal" | "warn" | "danger" = "normal"): void {
  const el = $("toast");
  el.textContent = msg;
  el.className = "toast" + (tone === "normal" ? "" : ` ${tone}`);
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.className = "toast";
  }, 4200);
}

function isAnesthesiaCorrect(): boolean {
  if (!activeCase) return false;
  if (activeCase.correctDiagnosis === "sound_monitor") return true;
  return (
    (!activeCase.requiresIANB || chosenTech === "ianb") &&
    (activeCase.requiresPlainAnesthetic ? chosenSol === "plain" : chosenSol !== "none") &&
    chosenTech !== "none"
  );
}

function switchStage(next: StageId): void {
  if (!activeCase) return;
  audio.stopAll();
  mouth.cavity.resetStroke();
  mouth.setCutting(false);
  stage = next;

  if (stage === "treatment") {
    if (activeTool === "explorer" || activeTool === "cold" || activeTool === "percussion") {
      activeTool = "fissure_bur";
    }
    toolMode = true;
    updateModeButton();
    if (!treatmentCamInitialized) {
      treatmentCamInitialized = true;
      mouth.setCameraPreset("occlusal");
      updateCamPills("occlusal");
    }
    showToast("Tüm aletler açık — klinik kararınla tedaviyi tamamla!");
  } else {
    toolMode = false;
    updateModeButton();
  }
  updateTopBar();
  renderRightRail(true);
  updateMeters();
  updateChecklist();
}

function updateTopBar(): void {
  const pills = $("stage-pills");
  pills.innerHTML = STAGES.map(
    (s) =>
      `<button type="button" class="stage-pill ${s.id === stage ? "active" : ""}" data-stage="${s.id}"><span class="lbl-full">${s.label}</span><span class="lbl-short">${s.short}</span></button>`
  ).join("");
  pills.querySelectorAll<HTMLButtonElement>("[data-stage]").forEach((btn) => {
    btn.addEventListener("click", () => {
      audio.unlock();
      audio.playTap();
      switchStage(btn.dataset.stage as StageId);
    });
  });
  $("stat-case").textContent = `Hasta ${caseIdx + 1}/${shiftCases.length}`;
  $("stat-combo").textContent = `🔥 x${Math.max(1, combo)}`;
  $("stat-score").textContent = `${totalScore} p`;
}

function updateChecklist(): void {
  const host = document.getElementById("protocol-list");
  if (!host || !activeCase) return;
  const st = mouth.cavity.getStats();
  const chips: Array<{ ok: boolean; label: string }> = [
    { ok: chosenDiagnosis !== null, label: "Tanı" },
    { ok: chosenTech !== "none" && chosenSol !== "none", label: "Anestezi" },
    { ok: rubberDamPlaced, label: "Dam" },
    { ok: st.cariesRemainingPct <= 15, label: "Temizlik" },
  ];
  if (st.endoUsed) {
    chips.push({ ok: st.endoIrrigated, label: "İrrigasyon" });
    chips.push({ ok: st.endoObturated, label: "Gutta" });
  }
  chips.push({ ok: st.compositeFilledPct >= 60 && st.curedPct >= 65, label: "Dolgu/Işık" });
  chips.push({ ok: st.highSpotCleared, label: "Yükseklik" });
  host.innerHTML = chips
    .map((ch) => `<span class="check-chip ${ch.ok ? "ok" : ""}">${ch.ok ? "✓" : "○"} ${ch.label}</span>`)
    .join("");
}

function renderLeftRail(): void {
  if (!activeCase) return;
  const c = activeCase;
  $("left-rail").innerHTML = `
    <div>
      <h3 class="patient-name">${c.patientName}, ${c.age}</h3>
      <div class="patient-meta">${c.toothLabel} · ${c.blackClass}</div>
      <p class="complaint">"${c.chiefComplaint}"</p>
      ${c.specialNote ? `<div class="special-badge">🦷 ${c.specialNote}</div>` : ""}
      ${c.systemicAlert ? `<div class="alert-badge">⚠ ${c.systemicAlert}</div>` : ""}
    </div>
    <button type="button" id="xray-thumb" class="xray-box" title="Büyütmek için dokun" aria-label="Periapikal röntgeni büyüt">
      <img src="${c.radiographPath}" alt="Röntgen" />
      <span class="xray-tag">🔍 ${c.fdi}</span>
    </button>
    <div id="protocol-list" class="protocol-list"></div>
    <div class="diag-findings">
      <div class="finding"><strong>Soğuk Testi</strong>${examDone.cold ? c.coldResponse : "— Henüz yapılmadı"}</div>
      <div class="finding"><strong>Perküsyon</strong>${examDone.perc ? c.percussionResponse : "— Henüz yapılmadı"}</div>
      <div class="finding"><strong>Sond</strong>${examDone.explorer ? c.explorerFinding : "— Henüz yapılmadı"}</div>
    </div>
  `;
  $("xray-thumb").addEventListener("click", () => {
    ($("xray-modal-img") as HTMLImageElement).src = c.radiographPath;
    $("xray-modal-cap").textContent = `${c.toothLabel} — Periapikal Röntgen`;
    $("xray-modal").classList.remove("hidden");
  });
  updateChecklist();
}

function toolBtnHtml(tool: ToolId, name: string, sub: string, highlight = false, done = false): string {
  const isAct = activeTool === tool;
  return `
    <button type="button" class="tool-btn ${isAct ? "active" : ""} ${highlight ? "recommended" : ""} ${done ? "done" : ""}" data-tool="${tool}">
      ${highlight ? `<span class="next-pill">Yükseklik Al</span>` : ""}
      <span class="t-name">${name}</span>
      <span class="t-sub">${sub}</span>
    </button>
  `;
}

function renderRightRail(force = false): void {
  if (!activeCase) return;
  const c = activeCase;
  const st = mouth.cavity.getStats();
  const needHighSpotPolish = st.occlusionChecked && !st.highSpotCleared;
  const sig = `${stage}|${activeTool}|${needHighSpotPolish}|${rubberDamPlaced}|${st.dyeApplied}|${st.pulpExposed}|${st.mtaCapped}|${st.etchPct >= 30}|${st.compositeFilledPct >= 60}|${st.curedPct >= 65}|${st.endoUsed}|${st.endoIrrigated}|${st.endoObturated}|${st.canalsFound}|${st.occlusionChecked}|${st.highSpotCleared}|${examDone.cold}${examDone.perc}${examDone.explorer}|${chosenDiagnosis}|${chosenTech}|${chosenSol}`;
  if (!force && sig === lastTraySig) return;
  lastTraySig = sig;

  const rr = $("right-rail");

  if (stage === "exam") {
    rr.innerHTML = `
      <div class="dock-title">Muayene Testleri</div>
      <div class="choice-group">
        <button type="button" class="tool-btn ${examDone.cold ? "done" : ""}" data-exam="cold">
          <span class="t-name">❄ Soğuk Testi</span>
          <span class="t-sub">${examDone.cold ? "✓ Yapıldı — solda incele" : "Pulpa vitalite tepkisi"}</span>
        </button>
        <button type="button" class="tool-btn ${examDone.perc ? "done" : ""}" data-exam="perc">
          <span class="t-name">🔨 Perküsyon</span>
          <span class="t-sub">${examDone.perc ? "✓ Yapıldı — solda incele" : "Apikal hassasiyet"}</span>
        </button>
        <button type="button" class="tool-btn ${examDone.explorer ? "done" : ""}" data-exam="explorer">
          <span class="t-name">🪡 Dental Sond</span>
          <span class="t-sub">${examDone.explorer ? "✓ Yapıldı — solda incele" : "Fissür & yumuşaklık"}</span>
        </button>
      </div>
      <div class="dock-title" style="margin-top:4px">Tanı Seçimi</div>
      <div class="choice-group">
        <button type="button" class="dx-btn ${chosenDiagnosis === "sound_monitor" ? "active" : ""}" data-dx="sound_monitor">
          <strong>Sağlam · Takip</strong><span>Çürük yok, müdahale etme</span>
        </button>
        <button type="button" class="dx-btn ${chosenDiagnosis === "reversible_pulpitis" ? "active" : ""}" data-dx="reversible_pulpitis">
          <strong>Reversible Pulpitis</strong><span>Kısa süreli soğuk sızlaması</span>
        </button>
        <button type="button" class="dx-btn ${chosenDiagnosis === "irreversible_pulpitis" ? "active" : ""}" data-dx="irreversible_pulpitis">
          <strong>Irreversible Pulpitis</strong><span>Uzayan / gece ağrısı</span>
        </button>
        <button type="button" class="dx-btn ${chosenDiagnosis === "necrotic_apical_periodontitis" ? "active" : ""}" data-dx="necrotic_apical_periodontitis">
          <strong>Nekrotik / Apikal Lez.</strong><span>Vitalite negatif / perküsyon +</span>
        </button>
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
        renderRightRail(true);
      });
    });
    rr.querySelectorAll<HTMLButtonElement>("[data-dx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        audio.unlock();
        chosenDiagnosis = btn.dataset.dx as DiagnosisId;
        if (chosenDiagnosis === "sound_monitor") {
          finishCase();
          return;
        }
        audio.playTap();
        switchStage("anesthesia");
        showToast(
          c.requiresPlainAnesthetic
            ? "⚠ Sistemik uyarıyı kontrol et! Uygun anestezi + Rubber Dam seç."
            : "Anestezi tekniği, solüsyon ve Rubber Dam hazırla.",
          c.requiresPlainAnesthetic ? "warn" : "normal"
        );
      });
    });
    return;
  }

  if (stage === "anesthesia") {
    rr.innerHTML = `
      <div class="dock-title">Anestezi Tekniği</div>
      <div class="choice-group">
        <button type="button" class="tool-btn ${chosenTech === "infiltration" ? "active" : ""}" data-tech="infiltration">
          <span class="t-name">İnfiltrasyon</span><span class="t-sub">Üst çene / lokal</span>
        </button>
        <button type="button" class="tool-btn ${chosenTech === "ianb" ? "active" : ""}" data-tech="ianb">
          <span class="t-name">Mandibular Blok (IANB)</span><span class="t-sub">Alt molar (46)</span>
        </button>
      </div>
      <div class="dock-title" style="margin-top:4px">Solüsyon</div>
      <div class="choice-group">
        <button type="button" class="tool-btn ${chosenSol === "epinephrine" ? "active" : ""}" data-sol="epinephrine">
          <span class="t-name">Adrenalinli (1:100k)</span><span class="t-sub">Uzun süreli etki</span>
        </button>
        <button type="button" class="tool-btn ${chosenSol === "plain" ? "active" : ""}" data-sol="plain">
          <span class="t-name">Adrenalinsiz (Plain)</span><span class="t-sub">Hipertansiyon dostu</span>
        </button>
      </div>
      <div class="dock-title" style="margin-top:4px">İzolasyon</div>
      <button type="button" id="btn-dam" class="btn ${rubberDamPlaced ? "btn-ok" : ""}">
        ${rubberDamPlaced ? "✓ Rubber Dam Takıldı" : "🛡 Rubber Dam Tak"}
      </button>
      <button type="button" id="btn-go-treat" class="btn btn-primary" style="margin-top:auto">Tedaviye Başla →</button>
    `;
    rr.querySelectorAll<HTMLButtonElement>("[data-tech]").forEach((b) =>
      b.addEventListener("click", () => {
        chosenTech = b.dataset.tech as AnesthesiaTechnique;
        audio.playTap();
        updateChecklist();
        renderRightRail(true);
      })
    );
    rr.querySelectorAll<HTMLButtonElement>("[data-sol]").forEach((b) =>
      b.addEventListener("click", () => {
        chosenSol = b.dataset.sol as AnesthesiaSolution;
        audio.playTap();
        updateChecklist();
        renderRightRail(true);
      })
    );
    $("btn-dam").addEventListener("click", () => {
      rubberDamPlaced = !rubberDamPlaced;
      mouth.setRubberDamVisible(rubberDamPlaced);
      audio.playClampClick();
      showToast(rubberDamPlaced ? "Rubber Dam ve klips yerleştirildi." : "Rubber Dam çıkarıldı.");
      updateChecklist();
      renderRightRail(true);
    });
    $("btn-go-treat").addEventListener("click", () => {
      audio.unlock();
      audio.playTap();
      switchStage("treatment");
    });
    return;
  }

  // Open Sandbox Stage 3: ALL clinical tools available simultaneously (NO spoilers!)
  rr.innerHTML = `
    <div class="dock-title">Aşındırma & İzolasyon</div>
    <div class="tool-grid">
      ${toolBtnHtml("fissure_bur", "💨 Aeratör", "Fissür · Mine & Yükseklik", needHighSpotPolish)}
      ${toolBtnHtml("round_bur", "⚙ Angldruva", "Rond · Derin Çürük")}
      <button type="button" class="tool-btn ${st.dyeApplied ? "done" : ""}" id="btn-dye">
        <span class="t-name">🟣 Çürük Boyası</span>
        <span class="t-sub">${st.dyeApplied ? "✓ Uygulandı" : "1-tık vurgula"}</span>
      </button>
      <button type="button" class="tool-btn ${rubberDamPlaced ? "done" : ""}" id="btn-dam-quick">
        <span class="t-name">🛡 Rubber Dam</span>
        <span class="t-sub">${rubberDamPlaced ? "✓ Takılı (çıkar)" : "1-tık izole et"}</span>
      </button>
    </div>
    ${
      st.pulpExposed
        ? `<button type="button" id="btn-mta" class="btn ${st.mtaCapped ? "btn-ok" : "btn-danger pulse-cta"}">${st.mtaCapped ? "✓ MTA Kuafaj Tamam" : "🩸 MTA Direkt Kuafaj"}</button>`
        : ""
    }

    <div class="dock-title" style="margin-top:2px">Endodonti (Kanal)</div>
    <div class="tool-grid">
      ${toolBtnHtml("endo_kfile", "📏 K-File #25", `Kanal: ${st.canalsFound}/${st.canalsTotal}`, false, st.canalsFound >= st.canalsTotal && st.canalsTotal > 0)}
      <button type="button" class="tool-btn ${st.endoIrrigated ? "done" : ""}" id="btn-irrigate">
        <span class="t-name">💉 İrrigasyon</span>
        <span class="t-sub">${st.endoIrrigated ? "✓ NaOCl temiz" : "NaOCl yıkama"}</span>
      </button>
      <button type="button" class="tool-btn span-2 ${st.endoObturated ? "done" : ""}" id="btn-gutta">
        <span class="t-name">🟠 Gutta-Percha Kanal Dolgusu</span>
        <span class="t-sub">${st.endoObturated ? "✓ Kanallar sızdırmaz kapatıldı" : "Kanal ağızlarını obture et"}</span>
      </button>
    </div>

    <div class="dock-title" style="margin-top:2px">Restorasyon & Kapanış</div>
    <div class="tool-grid">
      ${toolBtnHtml("etch_bond", "💧 Asit & Bond", "Adezyon hazırlık", false, st.etchPct >= 30 || st.compositeFilledPct >= 60)}
      ${toolBtnHtml("composite", "🦷 Kompozit A2", "Kaviteyi kapat", false, st.compositeFilledPct >= 60)}
      ${toolBtnHtml("curing_light", "🔵 Mavi LED", "Polimerizasyon", false, st.curedPct >= 65)}
      <button type="button" class="tool-btn ${st.occlusionChecked ? "done" : ""}" id="btn-occ">
        <span class="t-name">🟦 Artikülasyon</span>
        <span class="t-sub">${st.highSpotCleared ? "✓ Dengeli" : st.occlusionChecked ? "Maviyi aeratörle al" : "Yükseklik ölç"}</span>
      </button>
    </div>

    <div class="tray-footer">
      <button type="button" id="btn-finish-case" class="btn btn-ok">✓ Tedaviyi Bitir</button>
      <button type="button" id="btn-skip-tray" class="btn btn-skip">⏭ Atla</button>
    </div>
  `;

  rr.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((b) =>
    b.addEventListener("click", () => {
      activeTool = b.dataset.tool as ToolId;
      toolMode = true;
      updateModeButton();
      audio.playTap();
      renderRightRail(true);
    })
  );
  $("btn-dye").addEventListener("click", () => {
    mouth.cavity.applyCariesDye();
    audio.playTap();
    showToast("Çürük boyası sürüldü: magenta alanlar enfekte dentin!", "warn");
    renderRightRail(true);
  });
  $("btn-dam-quick").addEventListener("click", () => {
    rubberDamPlaced = !rubberDamPlaced;
    mouth.setRubberDamVisible(rubberDamPlaced);
    audio.playClampClick();
    showToast(rubberDamPlaced ? "Rubber Dam yerleştirildi." : "Rubber Dam çıkarıldı.");
    updateChecklist();
    renderRightRail(true);
  });
  const mtaBtn = document.getElementById("btn-mta");
  if (mtaBtn) {
    mtaBtn.addEventListener("click", () => {
      mouth.cavity.applyMTACap();
      audio.playStamp(true);
      showToast("MTA direkt kuafaj uygulandı!");
      renderRightRail(true);
    });
  }
  $("btn-irrigate").addEventListener("click", () => {
    audio.unlock();
    const ok = mouth.cavity.applyEndoIrrigation();
    if (!ok) {
      audio.playTap();
      showToast("Önce K-File #25 ile kanal ağızlarını bul!", "warn");
      return;
    }
    audio.playColdSpray();
    showToast("Kanallar NaOCl ile irrige edildi — şimdi Gutta-Percha uygula.");
    updateChecklist();
    renderRightRail(true);
  });
  $("btn-gutta").addEventListener("click", () => {
    audio.unlock();
    const ok = mouth.cavity.applyGuttaPercha();
    if (!ok) {
      audio.playTap();
      showToast("Önce K-File #25 ile en az bir kanal bulmalısın!", "warn");
      return;
    }
    audio.playStamp(true);
    showToast("Gutta-Percha ile kanallar kapatıldı! Üstünü Asit-Bond + Kompozit A2 + LED ile ört.");
    updateChecklist();
    renderRightRail(true);
  });
  $("btn-occ").addEventListener("click", () => {
    audio.unlock();
    if (st.compositeFilledPct < 45) {
      audio.playTap();
      showToast("Önce Kompozit A2 ile kaviteyi doldur (%45+).", "warn");
      return;
    }
    mouth.cavity.applyOcclusionCheck();
    activeTool = "fissure_bur";
    toolMode = true;
    updateModeButton();
    audio.playTap();
    showToast(
      st.highSpotCleared
        ? "Kapanış dengeli! Artık tedaviyi bitirebilirsin."
        : "Mavi yükseklik işaretlendi! Seçili 💨 Aeratör ile nazikçe al.",
      st.highSpotCleared ? "normal" : "warn"
    );
    updateMeters();
    updateChecklist();
    renderRightRail(true);
  });
  $("btn-finish-case").addEventListener("click", finishCase);
  $("btn-skip-tray").addEventListener("click", skipCase);
}

function updateMeters(): void {
  if (!activeCase || stage !== "treatment") {
    $("meters").innerHTML = "";
    return;
  }
  const st = mouth.cavity.getStats();
  const cleanPct = Math.round(Math.max(0, 100 - st.cariesRemainingPct));
  const dangerCol = st.pulpExposed ? "#ff5b6e" : st.maxDepthPct > 68 ? "#ffb648" : "#38e09c";
  const highAlert = st.occlusionChecked && !st.highSpotCleared
    ? `<div class="meter high-spot-chip">🟦 Mavi Yüksekliği Aeratörle Al</div>`
    : "";
  const endoMeters = st.endoUsed || activeTool === "endo_kfile"
    ? `<div class="meter">Kanal ${st.canalsFound}/${st.canalsTotal}</div>
       <div class="meter">Apex: <span style="color:${Math.abs(st.apexDepthMm) < 0.25 ? "#38e09c" : "#ffb648"}">${st.apexDepthMm > 0 ? "+" : ""}${st.apexDepthMm} mm</span></div>`
    : "";

  $("meters").innerHTML = `
    <div class="meter">Temizlik %${cleanPct}<div class="meter-bar"><span style="width:${cleanPct}%;background:#38e09c"></span></div></div>
    <div class="meter">Derinlik %${st.maxDepthPct}<div class="meter-bar"><span style="width:${st.maxDepthPct}%;background:${dangerCol}"></span></div></div>
    <div class="meter">Dolgu %${Math.round(st.compositeFilledPct)}<div class="meter-bar"><span style="width:${st.compositeFilledPct}%"></span></div></div>
    <div class="meter">Işık %${Math.round(st.curedPct)}<div class="meter-bar"><span style="width:${st.curedPct}%;background:#4a9cff"></span></div></div>
    ${endoMeters}
    ${highAlert}
  `;
}

function updateModeButton(): void {
  const b = $("btn-mode");
  if (toolMode) {
    b.className = "mode-toggle";
    b.textContent = "🛠 Alet Kullan";
    mouth.controls.enabled = false;
  } else {
    b.className = "mode-toggle orbit";
    b.textContent = "🔄 Kamerayı Döndür";
    mouth.controls.enabled = true;
    mouth.cavity.resetStroke();
    mouth.setCutting(false);
    mouth.hideTool();
    audio.stopAll();
  }
}

function updateCamPills(id: CameraPresetId): void {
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
  treatmentCamInitialized = false;
  lastTraySig = "";
  caseStartMs = performance.now();

  mouth.activateCase(activeCase);
  updateCamPills("buccal");
  toolMode = false;
  updateModeButton();
  updateTopBar();
  renderLeftRail();
  renderRightRail(true);
  updateMeters();
  showToast(`Yeni hasta: ${activeCase.patientName} — Röntgeni büyüt ve muayene testlerini uygula.`);
}

function advanceOrReport(): void {
  if (caseIdx + 1 < shiftCases.length) {
    loadCase(caseIdx + 1);
  } else {
    showShiftReport();
  }
}

function skipCase(): void {
  if (!activeCase) return;
  audio.stopAll();
  audio.playTap();
  shiftHistory.push({
    patientName: activeCase.patientName,
    toothLabel: activeCase.toothLabel,
    fdi: activeCase.fdi,
    grade: "SKIP",
    score: 0,
    skipped: true,
    notes: ["Hasta tedavi edilmeden atlandı."],
  });
  combo = 0;
  advanceOrReport();
}

function showShiftReport(): void {
  audio.stopAll();
  const completed = shiftHistory.filter((r) => !r.skipped);
  const skippedCount = shiftHistory.length - completed.length;
  const avg = shiftHistory.length > 0
    ? Math.round(shiftHistory.reduce((acc, r) => acc + r.score, 0) / shiftHistory.length)
    : 0;
  let grade: LetterGrade = "F";
  if (avg >= 90) grade = "S";
  else if (avg >= 80) grade = "A";
  else if (avg >= 66) grade = "B";
  else if (avg >= 50) grade = "C";

  const verdicts: Record<LetterGrade, string> = {
    S: "Kusursuz nöbet! Asistanlık değil uzmanlık seviyesinde temiz protokol.",
    A: "Çok güçlü klinik performans. Küçük detaylara dikkatle S damgası çok yakın!",
    B: "İyi gidiyorsun. İzolasyon, irrigasyon ve kapanış kontrollerini aksatma.",
    C: "Orta düzey nöbet. Röntgen okuma ve endodonti kapama adımlarını pekiştir.",
    F: "Nöbet zor geçti — hastaları atlamadan ve dişi açık bırakmadan tekrar dene!",
  };

  const st = $("report-stamp");
  st.textContent = grade;
  st.className = `grade-stamp grade-${grade}`;
  $("report-summary").innerHTML = `
    <span class="stat-chip">Ort: <strong>${avg}/100</strong></span>
    <span class="stat-chip">Toplam: <strong>${totalScore} p</strong></span>
    <span class="stat-chip">Tamam: <strong>${completed.length}/${shiftHistory.length}</strong></span>
    <span class="stat-chip">Atlanan: <strong>${skippedCount}</strong></span>
    <span class="stat-chip combo">En İyi Seri: x${Math.max(1, maxCombo)}</span>
  `;
  $("report-verdict").textContent = verdicts[grade];
  $("report-list").innerHTML = shiftHistory
    .map(
      (r) => `
      <div class="report-row ${r.skipped ? "skipped" : ""}">
        <span class="r-badge grade-${r.skipped ? "SKIP" : r.grade}">${r.skipped ? "ATLA" : r.grade}</span>
        <div class="r-body">
          <strong>${r.patientName} · FDI ${r.fdi}</strong>
          <span>${r.notes[0] ?? ""}</span>
        </div>
        <span class="r-score">${r.skipped ? "0" : r.score} p</span>
      </div>
    `
    )
    .join("");
  $("report-modal").classList.remove("hidden");
  audio.playStamp(grade !== "F" && grade !== "C");
}

function finishCase(): void {
  if (!activeCase) return;
  audio.stopAll();
  const c = activeCase;
  const st = mouth.cavity.getStats();
  const elapsedSec = (performance.now() - caseStartMs) / 1000;

  const metrics: CaseMetrics = {
    diagnosisCorrect: chosenDiagnosis === c.correctDiagnosis,
    anesthesiaCorrect: isAnesthesiaCorrect(),
    rubberDamPlaced,
    cariesRemainingPct: st.cariesRemainingPct,
    soundRemovedPct: st.soundRemovedPct,
    pulpExposed: st.pulpExposed,
    mtaCapped: st.mtaCapped,
    compositeFilledPct: st.compositeFilledPct,
    curedPct: st.curedPct,
    occlusionChecked: st.occlusionChecked,
    highSpotCleared: st.highSpotCleared,
    canalsFound: st.canalsFound,
    canalsTotal: st.canalsTotal,
    apexHitAccuracy: st.apexHitAccuracy,
    endoIrrigated: st.endoIrrigated,
    endoObturated: st.endoObturated,
    unnecessaryEndo: !c.requiresEndo && st.endoUsed,
    painEvents,
    elapsedSec,
    unnecessaryDrillingPct: st.unnecessaryDrillingPct,
  };

  const ev = evaluateCase(c, metrics);
  if (ev.comboDelta > 0) combo += ev.comboDelta;
  else if (ev.comboDelta < 0) combo = 0;
  if (combo > maxCombo) maxCombo = combo;
  const earned = Math.round(ev.score * (1 + Math.min(combo, 5) * 0.1));
  totalScore += earned;

  shiftHistory.push({
    patientName: c.patientName,
    toothLabel: c.toothLabel,
    fdi: c.fdi,
    grade: ev.grade,
    score: ev.score,
    skipped: false,
    notes: ev.notes,
  });

  audio.playStamp(ev.grade !== "F" && ev.grade !== "C");

  const stamp = $("grade-stamp");
  stamp.textContent = ev.grade;
  stamp.className = `grade-stamp grade-${ev.grade}`;
  $("grade-title").textContent = `${c.patientName} — Hoca Notu`;
  $("grade-score").textContent = `Puan: ${ev.score}/100 (+${earned} · Seri x${Math.max(1, combo)})`;
  $("grade-notes").innerHTML = ev.notes.map((n) => `<li>• ${n}</li>`).join("");
  $("btn-next-case").textContent = caseIdx + 1 < shiftCases.length ? "Sıradaki Hasta →" : "📋 Nöbet Raporunu Gör →";
  $("grade-modal").classList.remove("hidden");
  updateTopBar();
}

function startShift(daily: boolean): void {
  audio.unlock();
  audio.playTap();
  const forceAhmet = !daily && new URLSearchParams(window.location.search).get("patient") === "ahmet";
  shiftCases = forceAhmet
    ? [createAhmetBasaranCase(), ...generateShift(false).filter((c) => c.patientName !== "Ahmet Başaran").slice(0, 4)]
    : generateShift(daily);
  shiftHistory = [];
  combo = 0;
  maxCombo = 0;
  totalScore = 0;
  $("report-modal").classList.add("hidden");
  $("start-overlay").style.display = "none";
  $("hud").classList.remove("hidden");
  loadCase(0);
}

// Wire buttons
$("btn-start-shift").addEventListener("click", () => startShift(false));
$("btn-start-daily").addEventListener("click", () => startShift(true));
$("btn-skip-top").addEventListener("click", skipCase);
$("btn-restart-shift").addEventListener("click", () => startShift(false));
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
  advanceOrReport();
});

// Touch-offset ergonomic surgical pointer interaction
const reticle = $("reticle");
const dom = mouth.renderer.domElement;

dom.addEventListener("pointerdown", (e) => {
  if (!toolMode || stage !== "treatment") return;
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

    if (pointerDown && toolMode && stage === "treatment") {
      const { result } = mouth.applyToolAtClientPoint(pointerX, pointerY, activeTool, dt, isAnesthesiaCorrect());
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
          showToast("⚠ PULPA AÇILDI! Duruma göre MTA Kuafaj veya Kanal Tedavisi seç.", "danger");
        }
        if (result.highSpotJustCleared) {
          audio.playStamp(true);
          showToast("Harika! Mavi yükseklik alındı — tedaviyi bitirebilirsin.");
        }
        if (result.painTriggered) {
          painEvents++;
          audio.playPainAlert();
          mouth.triggerPainWince();
          showToast("Hasta irkildi! 2. Hazırlık sekmesinden anesteziyi kontrol et.", "warn");
        }
        if (result.canalJustFound) {
          audio.playStamp(true);
          showToast(`Kanal ağzı bulundu: ${result.canalJustFound}!`);
        }
        updateMeters();
        updateChecklist();
        renderRightRail(false);
      } else {
        audio.updateDrill(false, true, 0);
      }
    }
  }
}

void mouth.loadAssets().then(() => {
  showToast("Poliklinik hazır.");
  gameTick();
});
