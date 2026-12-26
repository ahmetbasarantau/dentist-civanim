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
      <p>Hastayı muayene et, doğru tanıyı koy, anestezi ve Rubber Dam hazırla; tüm aletlerin elinin altında olduğu tedavi tepsisiyle vakayı bitir!</p>
      <div class="flow-steps">
        <span>1. Muayene</span>
        <span>2. Hazırlık</span>
        <span>3. Tedavi</span>
        <span>4. Kontrol</span>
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
`;

const audio = new ClinicAudio();
const canvasHost = document.getElementById("canvas-host")!;
const mouth = new MouthScene(canvasHost);

let shiftCases: DentalCase[] = [];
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

function getRecommendedStep(): ToolId | "finish" | "mta" | null {
  if (!activeCase) return null;
  const st = mouth.cavity.getStats();
  if (st.pulpExposed && !activeCase.requiresEndo && !st.mtaCapped) return "mta";
  if (activeCase.requiresEndo) {
    if (st.cariesRemainingPct > 18) return "fissure_bur";
    if (st.canalsFound < st.canalsTotal || st.apexHitAccuracy < 0.72) return "endo_kfile";
    return "finish";
  }
  if (activeCase.correctDiagnosis === "sound_monitor") return "finish";
  if (st.occlusionChecked) return st.highSpotCleared ? "finish" : "fissure_bur";
  if (st.compositeFilledPct >= 65 && st.curedPct >= 70) return "articulating_paper";
  if (st.compositeFilledPct >= 65) return "curing_light";
  if (st.cariesRemainingPct > 15 && st.compositeFilledPct < 25) {
    return activeCase.cariesDepthFraction > 0.72 ? "round_bur" : "fissure_bur";
  }
  if (st.etchPct >= 30 || st.compositeFilledPct >= 25) return "composite";
  return "etch_bond";
}

function switchStage(next: StageId): void {
  if (!activeCase) return;
  audio.stopAll();
  mouth.cavity.resetStroke();
  mouth.setCutting(false);
  stage = next;

  if (stage === "treatment") {
    if (activeTool === "explorer" || activeTool === "cold" || activeTool === "percussion") {
      activeTool = activeCase.cariesDepthFraction > 0.72 ? "round_bur" : "fissure_bur";
    }
    toolMode = true;
    updateModeButton();
    if (!treatmentCamInitialized) {
      treatmentCamInitialized = true;
      mouth.setCameraPreset("occlusal");
      updateCamPills("occlusal");
    }
    showToast("Tüm aletler sağ tepside hazır — Sıradaki etiketi seni yönlendirir.");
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
  const c = activeCase;
  const chips: Array<{ ok: boolean; label: string }> = [
    { ok: chosenDiagnosis !== null, label: "Tanı" },
    { ok: chosenTech !== "none" && chosenSol !== "none", label: "Anestezi" },
    { ok: rubberDamPlaced, label: "Dam" },
    { ok: st.cariesRemainingPct <= 15 || c.correctDiagnosis === "sound_monitor", label: "Temizlik" },
  ];
  if (c.requiresEndo) {
    chips.push({ ok: st.canalsFound >= st.canalsTotal && st.canalsTotal > 0, label: "Kanallar" });
    chips.push({ ok: st.apexHitAccuracy >= 0.72, label: "Apex" });
  } else {
    chips.push({ ok: st.compositeFilledPct >= 65 && st.curedPct >= 70, label: "Dolgu/Işık" });
    chips.push({ ok: st.highSpotCleared, label: "Yükseklik" });
  }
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

function toolBtnHtml(
  tool: ToolId,
  name: string,
  sub: string,
  rec: ToolId | "finish" | "mta" | null,
  done = false
): string {
  const isAct = activeTool === tool;
  const isRec = rec === tool;
  return `
    <button type="button" class="tool-btn ${isAct ? "active" : ""} ${isRec ? "recommended" : ""} ${done ? "done" : ""}" data-tool="${tool}">
      ${isRec ? `<span class="next-pill">Sıradaki</span>` : ""}
      <span class="t-name">${name}</span>
      <span class="t-sub">${sub}</span>
    </button>
  `;
}

function renderRightRail(force = false): void {
  if (!activeCase) return;
  const c = activeCase;
  const st = mouth.cavity.getStats();
  const rec = getRecommendedStep();
  const sig = `${stage}|${activeTool}|${rec}|${rubberDamPlaced}|${st.dyeApplied}|${st.pulpExposed}|${st.mtaCapped}|${st.etchPct >= 30}|${st.compositeFilledPct >= 65}|${st.curedPct >= 70}|${st.occlusionChecked}|${st.highSpotCleared}|${examDone.cold}${examDone.perc}${examDone.explorer}|${chosenDiagnosis}|${chosenTech}|${chosenSol}`;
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
          <strong>Sağlam · Takip</strong><span>Çürük yok, frezleme!</span>
        </button>
        <button type="button" class="dx-btn ${chosenDiagnosis === "reversible_pulpitis" ? "active" : ""}" data-dx="reversible_pulpitis">
          <strong>Reversible Pulpitis</strong><span>Kısa soğuk ağrısı → Dolgu</span>
        </button>
        <button type="button" class="dx-btn ${chosenDiagnosis === "irreversible_pulpitis" ? "active" : ""}" data-dx="irreversible_pulpitis">
          <strong>Irreversible Pulpitis</strong><span>Uzayan/gece ağrısı → Kanal</span>
        </button>
        <button type="button" class="dx-btn ${chosenDiagnosis === "necrotic_apical_periodontitis" ? "active" : ""}" data-dx="necrotic_apical_periodontitis">
          <strong>Nekrotik / Apikal Lez.</strong><span>Vitalite negatif → Kanal</span>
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

  // Unified Stage 3: Treatment Tray (ALL tools visible together!)
  rr.innerHTML = `
    <div class="dock-title">Aşındırma & Temizleme</div>
    <div class="tool-grid">
      ${toolBtnHtml("fissure_bur", "💨 Aeratör", "Fissür · Mine & Yükseklik", rec)}
      ${toolBtnHtml("round_bur", "⚙ Angldruva", "Rond · Derin Çürük", rec)}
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
      st.pulpExposed && !c.requiresEndo
        ? `<button type="button" id="btn-mta" class="btn ${st.mtaCapped ? "btn-ok" : "btn-danger pulse-cta"}">${st.mtaCapped ? "✓ MTA Kuafaj Tamam" : "🩸 MTA Direkt Kuafaj"}</button>`
        : ""
    }
    ${
      c.requiresEndo
        ? `
          <div class="dock-title" style="margin-top:4px">Endodonti</div>
          <div class="choice-group">
            ${toolBtnHtml("endo_kfile", "📏 K-File #25", `Kanallar: ${c.canalNames.join(", ")} · 0.0 mm`, rec, st.canalsFound >= st.canalsTotal && st.apexHitAccuracy >= 0.72)}
          </div>
        `
        : `
          <div class="dock-title" style="margin-top:4px">Restorasyon & Yükseklik</div>
          <div class="tool-grid">
            ${toolBtnHtml("etch_bond", "💧 Asit & Bond", "Adezyon hazırlık", rec, st.etchPct >= 30 || st.compositeFilledPct >= 65)}
            ${toolBtnHtml("composite", "🦷 Kompozit A2", "3D kaviteyi doldur", rec, st.compositeFilledPct >= 65)}
            ${toolBtnHtml("curing_light", "🔵 Mavi LED", "Polimerizasyon", rec, st.curedPct >= 70)}
            <button type="button" class="tool-btn ${rec === "articulating_paper" ? "recommended" : ""} ${st.occlusionChecked ? "done" : ""}" id="btn-occ">
              ${rec === "articulating_paper" ? `<span class="next-pill">Sıradaki</span>` : ""}
              <span class="t-name">🟦 Artikülasyon</span>
              <span class="t-sub">${st.highSpotCleared ? "✓ Yükseklik alındı" : st.occlusionChecked ? "Mavi noktayı düzelt!" : "1-tık yükseklik ölç"}</span>
            </button>
          </div>
        `
    }
    <button type="button" id="btn-finish-case" class="btn ${rec === "finish" ? "btn-ok pulse-cta" : "btn-finish-dim"}" style="margin-top:auto">
      ✓ Tedaviyi Bitir
    </button>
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
    showToast("Çürük boyası sürüldü: pembe/magenta alanlar enfekte dentin!", "warn");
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
      showToast("MTA direkt kuafaj uygulandı! Pulpa korundu.");
      renderRightRail(true);
    });
  }
  const occBtn = document.getElementById("btn-occ");
  if (occBtn) {
    occBtn.addEventListener("click", () => {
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
  }
  $("btn-finish-case").addEventListener("click", finishCase);
}

function updateMeters(): void {
  if (!activeCase || stage !== "treatment") {
    $("meters").innerHTML = "";
    return;
  }
  const st = mouth.cavity.getStats();
  const cleanPct = Math.round(Math.max(0, 100 - st.cariesRemainingPct));
  const dangerCol = st.pulpExposed ? "#ff5b6e" : st.maxDepthPct > 68 ? "#ffb648" : "#38e09c";

  if (activeCase.requiresEndo) {
    $("meters").innerHTML = `
      <div class="meter">Temizlik %${cleanPct}<div class="meter-bar"><span style="width:${cleanPct}%;background:#38e09c"></span></div></div>
      <div class="meter">Kanallar ${st.canalsFound}/${st.canalsTotal}</div>
      <div class="meter">Apex: <span style="color:${Math.abs(st.apexDepthMm) < 0.25 ? "#38e09c" : "#ffb648"}">${st.apexDepthMm > 0 ? "+" : ""}${st.apexDepthMm} mm</span></div>
    `;
  } else {
    const highAlert = st.occlusionChecked && !st.highSpotCleared
      ? `<div class="meter high-spot-chip">🟦 Mavi Yüksekliği Aeratörle Al</div>`
      : "";
    $("meters").innerHTML = `
      <div class="meter">Temizlik %${cleanPct}<div class="meter-bar"><span style="width:${cleanPct}%;background:#38e09c"></span></div></div>
      <div class="meter">Derinlik %${st.maxDepthPct}<div class="meter-bar"><span style="width:${st.maxDepthPct}%;background:${dangerCol}"></span></div></div>
      <div class="meter">Dolgu %${Math.round(st.compositeFilledPct)}<div class="meter-bar"><span style="width:${st.compositeFilledPct}%"></span></div></div>
      <div class="meter">Işık %${Math.round(st.curedPct)}<div class="meter-bar"><span style="width:${st.curedPct}%;background:#4a9cff"></span></div></div>
      ${highAlert}
    `;
  }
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
  const forceAhmet = !daily && new URLSearchParams(window.location.search).get("patient") === "ahmet";
  shiftCases = forceAhmet
    ? [createAhmetBasaranCase(), ...generateShift(false).filter((c) => c.patientName !== "Ahmet Başaran").slice(0, 4)]
    : generateShift(daily);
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
          showToast("⚠ PULPA PERFORASYONU! Sağdan hemen MTA Direkt Kuafaj uygula!", "danger");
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
