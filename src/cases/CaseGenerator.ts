import {
  CaseEvaluation,
  CaseMetrics,
  ClinicalCaseType,
  DentalCase,
  DiagnosisId,
  LetterGrade,
  ToothFamily,
} from "../types";

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function todaySeed(): number {
  const d = new Date();
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

const NAMES = [
  "Elif Yılmaz",
  "Mert Kaya",
  "Zeynep Demir",
  "Caner Arslan",
  "Selin Aydın",
  "Burak Öztürk",
  "Derya Şahin",
  "Emre Çelik",
  "İrem Koç",
  "Kerem Aksoy",
];

const TOOTH_INFO: Record<ToothFamily, { fdi: number; label: string; canals: string[]; ianb: boolean }> = {
  molar_46: { fdi: 46, label: "Alt Sağ 1. Molar (46)", canals: ["MB", "ML", "D"], ianb: true },
  premolar_14: { fdi: 14, label: "Üst Sağ 1. Premolar (14)", canals: ["B", "P"], ianb: false },
  incisor_11: { fdi: 11, label: "Üst Sağ Santral (11)", canals: ["C"], ianb: false },
};

interface Template {
  caseType: ClinicalCaseType;
  diagnosis: DiagnosisId;
  requiresEndo: boolean;
  depth: number;
  hasPA: boolean;
  blackClass: DentalCase["blackClass"];
  complaint: string;
  cold: string;
  perc: string;
  explorer: string;
  trap?: string;
}

const TEMPLATES: Template[] = [
  {
    caseType: "caries_dentin_moderate",
    diagnosis: "reversible_pulpitis",
    requiresEndo: false,
    depth: 0.52,
    hasPA: false,
    blackClass: "Black I",
    complaint: "Soğuk su ve tatlıda kısa süreli sızlama oluyor.",
    cold: "Keskin ağrı, 3 sn sonra geçiyor (vital).",
    perc: "Negatif (−) — apikal hassasiyet yok.",
    explorer: "Fissürde takılma ve yumuşamış dentin hissediliyor.",
  },
  {
    caseType: "caries_deep_reversible",
    diagnosis: "reversible_pulpitis",
    requiresEndo: false,
    depth: 0.80,
    hasPA: false,
    blackClass: "Black II",
    complaint: "Yemek yerken ve soğukta sızlıyor, uyutmuyor.",
    cold: "Şiddetli ama 5 sn içinde sönüyor (reversible).",
    perc: "Negatif (−).",
    explorer: "Proksimalde derin kavitasyon, pulpaya yakın yumuşak taban.",
    trap: "Derin çürük! Çelik rond kullan — fissür frez pulpayı delebilir.",
  },
  {
    caseType: "caries_pulpal_irreversible",
    diagnosis: "irreversible_pulpitis",
    requiresEndo: true,
    depth: 0.96,
    hasPA: false,
    blackClass: "Black II",
    complaint: "Gece zonklayarak uyandırdı, ağrı kesici etki etmiyor.",
    cold: "Şiddetli ve 35+ sn uzayan ağrı (irreversible!).",
    perc: "Hafif hassas (±).",
    explorer: "Geniş yumuşak lezyon, pulpa boynuzu riski çok yüksek.",
  },
  {
    caseType: "necrotic_periapical_lesion",
    diagnosis: "necrotic_apical_periodontitis",
    requiresEndo: true,
    depth: 1.0,
    hasPA: true,
    blackClass: "Black I",
    complaint: "Üstüne basamıyorum, kök ucunda dolgunluk ve ağrı var.",
    cold: "Yanıt yok (−) — devital / nekrotik.",
    perc: "Belirgin pozitif (+++) hassasiyet!",
    explorer: "Derin çürük açık pulpa odasına ulaşıyor.",
  },
  {
    caseType: "sound",
    diagnosis: "sound_monitor",
    requiresEndo: false,
    depth: 0.0,
    hasPA: false,
    blackClass: "— (Sağlam)",
    complaint: "Yanağım ve çenem ağrıyor, buradaki dişimden şüphelendim.",
    cold: "Normal, hafif kısa soğukluk hissi (vital).",
    perc: "Negatif (−).",
    explorer: "Yüzey sert ve pürüzsüz, çürük/takılma yok!",
    trap: "TUZAK VAKA: Yansıyan ağrı / sağlam diş! Sakın frezleme — takip seç.",
  },
];

export function generateShift(daily = false, seedOverride?: number): DentalCase[] {
  const seed = seedOverride ?? (daily ? todaySeed() : Math.floor(Math.random() * 1_000_000));
  const rng = mulberry32(seed);
  const families: ToothFamily[] = ["molar_46", "premolar_14", "incisor_11"];
  const cases: DentalCase[] = [];

  // Ensure rich variety: 1 moderate molar, 1 deep trap (hypertension), 1 endo, 1 premolar/incisor, 1 sound/endo
  const plan: Array<{ fam: ToothFamily; tplIdx: number; htn?: boolean }> = [
    { fam: "molar_46", tplIdx: 0, htn: false },
    { fam: "premolar_14", tplIdx: 1, htn: true },
    { fam: "molar_46", tplIdx: 2, htn: false },
    { fam: "incisor_11", tplIdx: rng() > 0.5 ? 3 : 0, htn: rng() > 0.55 },
    { fam: families[Math.floor(rng() * 3)], tplIdx: rng() > 0.35 ? 4 : 3, htn: false },
  ];

  for (let i = 0; i < plan.length; i++) {
    const p = plan[i];
    const tpl = TEMPLATES[p.tplIdx];
    const tInfo = TOOTH_INFO[p.fam];
    const isHtn = !!p.htn;
    const radKey = `${p.fam}_${tpl.caseType}`;
    cases.push({
      id: `case_${seed}_${i + 1}`,
      patientName: NAMES[(i * 2 + Math.floor(rng() * 3)) % NAMES.length],
      age: 19 + Math.floor(rng() * 44),
      toothFamily: p.fam,
      fdi: tInfo.fdi,
      toothLabel: tInfo.label,
      caseType: tpl.caseType,
      blackClass: tpl.blackClass,
      chiefComplaint: tpl.complaint,
      systemicAlert: isHtn ? "Kontrolsüz Hipertansiyon (178/104 mmHg)" : null,
      requiresPlainAnesthetic: isHtn,
      requiresIANB: tInfo.ianb && tpl.diagnosis !== "sound_monitor",
      isTrap: isHtn || !!tpl.trap,
      trapHint: isHtn
        ? "Adrenalinli anestezik hipertansiyon krizini tetikler — adrenalinsiz seç!"
        : tpl.trap ?? null,
      correctDiagnosis: tpl.diagnosis,
      requiresEndo: tpl.requiresEndo,
      radiographPath: `./assets/radiographs/${radKey}.webp`,
      cariesDepthFraction: tpl.depth,
      hasPeriapicalLesion: tpl.hasPA,
      coldResponse: tpl.cold,
      percussionResponse: tpl.perc,
      explorerFinding: tpl.explorer,
      canalNames: tInfo.canals,
      targetTimeSec: tpl.diagnosis === "sound_monitor" ? 45 : tpl.requiresEndo ? 120 : 95,
    });
  }
  return cases;
}

export function evaluateCase(c: DentalCase, m: CaseMetrics): CaseEvaluation {
  let score = 100;
  const notes: string[] = [];

  if (!m.diagnosisCorrect) {
    score -= 30;
    notes.push("Tanı hatalı — soğuk testi süresi, perküsyon ve röntgeni birlikte oku.");
  }

  if (c.correctDiagnosis === "sound_monitor") {
    if (m.unnecessaryDrillingPct > 4) {
      score -= 45;
      notes.push("Sağlam dişi gereksiz frezledin! Yansıyan ağrıda konservatif takip şart.");
    } else {
      notes.push("Harika klinik karar: sağlam dişe gereksiz müdahale yapılmadı.");
    }
  } else {
    if (!m.anesthesiaCorrect) {
      score -= 18;
      if (c.requiresPlainAnesthetic) {
        notes.push("Kontrolsüz hipertansiyonda adrenalinsiz solüsyon seçmeliydin.");
      } else if (c.requiresIANB) {
        notes.push("Alt molar (46) için infiltrasyon değil Mandibular Blok (IANB) gerekir.");
      } else {
        notes.push("Anestezi protokolü uygun değildi.");
      }
    }
    if (!m.rubberDamPlaced) {
      score -= 10;
      notes.push("Rubber Dam izolasyonu atlandı — tükürük kontaminasyonu riski.");
    }
    if (m.cariesRemainingPct > 12) {
      score -= Math.min(28, Math.round(m.cariesRemainingPct * 0.45));
      notes.push(`Kavite tabanında %${Math.round(m.cariesRemainingPct)} enfekte çürük kaldı (çürük boyası kullan).`);
    }
    if (m.soundRemovedPct > 18) {
      score -= Math.min(18, Math.round((m.soundRemovedPct - 18) * 0.55));
      notes.push("Sağlıklı dentini fazla kaldırdın — derinlerde çelik rond tercih et.");
    }
    if (!c.requiresEndo && m.pulpExposed) {
      if (m.mtaCapped) {
        score -= 12;
        notes.push("Nokta perforasyon oldu ama MTA direkt kuafaj ile dişi kurtardın.");
      } else {
        score -= 32;
        notes.push("Vital pulpayı perfore ettin ve MTA kuafaj uygulamadın!");
      }
    }
    if (c.requiresEndo) {
      if (m.canalsFound < m.canalsTotal) {
        score -= 16;
        notes.push(`${m.canalsTotal - m.canalsFound} kanal ağzı bulunamadı (${c.canalNames.join(", ")}).`);
      }
      if (m.apexHitAccuracy < 0.72) {
        score -= 14;
        notes.push("Apex Locator yeşil 0.0 mm çalışma boyuna tam oturmadı.");
      }
    } else {
      if (m.compositeFilledPct < 65) {
        score -= 14;
        notes.push("Kompozit restorasyon eksik kaldı.");
      }
      if (m.curedPct < 70) {
        score -= 10;
        notes.push("Mavi LED polimerizasyon süresi yetersiz.");
      }
      if (!m.occlusionChecked) {
        score -= 8;
        notes.push("Artikülasyon kağıdıyla yükseklik kontrolü yapılmadı.");
      } else if (!m.highSpotCleared) {
        score -= 5;
        notes.push("Artikülasyon kağıdındaki mavi yüksekliği aeratörle düzeltmeliydin.");
      }
    }
  }

  score -= Math.min(12, m.painEvents * 3);
  if (m.elapsedSec <= c.targetTimeSec) {
    score += 5;
  }
  score = Math.max(0, Math.min(100, Math.round(score)));

  let grade: LetterGrade = "F";
  if (score >= 92) grade = "S";
  else if (score >= 82) grade = "A";
  else if (score >= 68) grade = "B";
  else if (score >= 52) grade = "C";

  if (notes.length === 0) {
    notes.push("Tertemiz klinik protokol! Kombo serin devam ediyor.");
  }

  return {
    grade,
    score,
    notes: notes.slice(0, 3),
    comboDelta: grade === "S" || grade === "A" ? 1 : grade === "B" ? 0 : -999,
  };
}
