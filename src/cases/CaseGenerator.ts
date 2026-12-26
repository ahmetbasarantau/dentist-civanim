import {
  CariesLocation,
  CaseEvaluation,
  CaseMetrics,
  ClinicalCaseType,
  DentalCase,
  DiagnosisId,
  LetterGrade,
  MouthLandmarksFile,
  ToothFamily,
  ToothLandmark,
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
  "Melis Yıldız",
  "Ege Karaca",
  "Sude Polat",
  "Barış Erdoğan",
  "Nazlı Güneş",
  "Kaan Özkan",
];

function shuffle<T>(arr: T[], rng: () => number): T[] {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const FALLBACK_LANDMARKS: Record<string, ToothLandmark> = {
  fdi_46: {
    key: "fdi_46",
    fdi: 46,
    jaw: "LowerJaw",
    label: "Alt Sağ 1. Molar (46)",
    toothType: "lower_molar",
    canals: ["MB", "ML", "D"],
    patchRadius: 0.36,
    requiresIANB: true,
    isAnterior: false,
    position: [-2.04, -1.14, -0.42],
    normal: [0.24, 0.88, 0.42],
    tangent: [-0.96, 0.26, 0],
    bitangent: [-0.11, -0.40, 0.91],
    theta: -0.78,
  },
  fdi_14: {
    key: "fdi_14",
    fdi: 14,
    jaw: "UpperJaw",
    label: "Üst Sağ 1. Premolar (14)",
    toothType: "upper_premolar",
    canals: ["B", "P"],
    patchRadius: 0.30,
    requiresIANB: false,
    isAnterior: false,
    position: [-1.76, 1.32, 0.90],
    normal: [0.13, -0.96, 0.26],
    tangent: [0.99, 0.13, 0],
    bitangent: [-0.04, 0.26, 0.96],
    theta: -0.5,
  },
  fdi_11: {
    key: "fdi_11",
    fdi: 11,
    jaw: "UpperJaw",
    label: "Üst Sağ Santral (11)",
    toothType: "upper_central",
    canals: ["C"],
    patchRadius: 0.28,
    requiresIANB: false,
    isAnterior: true,
    position: [-0.42, 2.53, 2.10],
    normal: [-0.08, 0.19, 0.98],
    tangent: [0, -0.98, 0.19],
    bitangent: [1.0, 0.01, 0.08],
    theta: -0.11,
  },
};

interface Template {
  caseType: ClinicalCaseType;
  location: CariesLocation;
  diagnosis: DiagnosisId;
  requiresEndo: boolean;
  depth: number;
  hasPA: boolean;
  complaint: string;
  cold: string;
  perc: string;
  explorer: string;
  trap?: string;
}

const TEMPLATES: Template[] = [
  {
    caseType: "occlusal_shallow",
    location: "occlusal",
    diagnosis: "reversible_pulpitis",
    requiresEndo: false,
    depth: 0.25,
    hasPA: false,
    complaint: "Fırçalarken fissürde koyuluk gördüm, bazen tatlıda hafif sızlıyor.",
    cold: "Hafif, kısa süreli hassasiyet (1–2 sn, vital).",
    perc: "Negatif (−).",
    explorer: "Yüzeyel fissürde hafif takılma, dentin sağlam.",
  },
  {
    caseType: "occlusal_moderate",
    location: "occlusal",
    diagnosis: "reversible_pulpitis",
    requiresEndo: false,
    depth: 0.50,
    hasPA: false,
    complaint: "Soğuk su ve tatlıda kısa süreli sızlama oluyor.",
    cold: "Keskin ağrı, 3 sn sonra geçiyor (vital).",
    perc: "Negatif (−) — apikal hassasiyet yok.",
    explorer: "Okluzal fissürde takılma ve yumuşamış dentin hissediliyor.",
  },
  {
    caseType: "proximal_mesial_moderate",
    location: "mesial",
    diagnosis: "reversible_pulpitis",
    requiresEndo: false,
    depth: 0.56,
    hasPA: false,
    complaint: "İki diş arasına yemek kaçıyor, soğukta sızlama başlıyor.",
    cold: "Kısa süreli keskin sızlama (3–4 sn, vital).",
    perc: "Negatif (−).",
    explorer: "Meziyal arayüzde kavitasyon ve yumuşak dentin hissediliyor.",
  },
  {
    caseType: "proximal_distal_deep",
    location: "distal",
    diagnosis: "reversible_pulpitis",
    requiresEndo: false,
    depth: 0.80,
    hasPA: false,
    complaint: "Yemek yerken ve soğukta çok sızlıyor, uyutmuyor.",
    cold: "Şiddetli ama 5 sn içinde sönüyor (reversible).",
    perc: "Negatif (−).",
    explorer: "Distal arayüzde derin kavitasyon, pulpaya yakın yumuşak taban.",
    trap: "Derin arayüz çürüğü! Çelik rond kullan — fissür frez pulpayı delebilir.",
  },
  {
    caseType: "proximal_irreversible",
    location: "distal",
    diagnosis: "irreversible_pulpitis",
    requiresEndo: true,
    depth: 0.96,
    hasPA: false,
    complaint: "Gece zonklayarak uyandırdı, ağrı kesici etki etmiyor.",
    cold: "Şiddetli ve 35+ sn uzayan ağrı (irreversible!).",
    perc: "Hafif hassas (±).",
    explorer: "Derin distal lezyon, pulpa boynuzuna ulaşmış yumuşak dentin.",
  },
  {
    caseType: "occlusal_necrotic_apical",
    location: "occlusal",
    diagnosis: "necrotic_apical_periodontitis",
    requiresEndo: true,
    depth: 1.0,
    hasPA: true,
    complaint: "Üstüne basamıyorum, kök ucunda dolgunluk ve şiddetli ağrı var.",
    cold: "Yanıt yok (−) — devital / nekrotik.",
    perc: "Belirgin pozitif (+++) hassasiyet!",
    explorer: "Derin santral çürük açık pulpa odasına ulaşıyor.",
  },
  {
    caseType: "cervical_black5",
    location: "cervical",
    diagnosis: "reversible_pulpitis",
    requiresEndo: false,
    depth: 0.48,
    hasPA: false,
    complaint: "Dişeti kenarında fırçalarken ve soğukta batma oluyor.",
    cold: "Kısa süreli keskin hassasiyet (2–3 sn, vital).",
    perc: "Negatif (−).",
    explorer: "Servikal bölgede (dişeti sınırı) koyu ve yumuşak lezyon.",
  },
  {
    caseType: "sound",
    location: "none",
    diagnosis: "sound_monitor",
    requiresEndo: false,
    depth: 0.0,
    hasPA: false,
    complaint: "Yanağım ve çenem ağrıyor, buradaki dişimden şüphelendim.",
    cold: "Normal, hafif kısa soğukluk hissi (vital).",
    perc: "Negatif (−).",
    explorer: "Yüzey sert ve pürüzsüz, çürük/takılma yok!",
    trap: "TUZAK VAKA: Yansıyan ağrı / sağlam diş! Sakın frezleme — takip seç.",
  },
];

const LAST_FIRST_KEY = "dentist_civanim_last_first";

function getLandmarkPool(meta?: MouthLandmarksFile | null): ToothLandmark[] {
  const map = meta?.landmarks ?? FALLBACK_LANDMARKS;
  return Object.values(map);
}

function getBlackClass(tpl: Template, isAnterior: boolean): DentalCase["blackClass"] {
  if (tpl.diagnosis === "sound_monitor") return "— (Sağlam)";
  if (tpl.location === "cervical") return "Black V";
  if (tpl.location === "mesial" || tpl.location === "distal") {
    return isAnterior ? "Black III" : "Black II";
  }
  return "Black I";
}

function buildCaseFrom(
  id: string,
  patientName: string,
  age: number,
  lm: ToothLandmark,
  tpl: Template,
  isHtn: boolean,
  extra?: Partial<Pick<DentalCase, "missingLowerFirstMolars" | "specialNote">>
): DentalCase {
  const tType = lm.toothType ?? (lm.fdi % 10 >= 6 ? (lm.jaw === "UpperJaw" ? "upper_molar" : "lower_molar") : "upper_premolar");
  const isAnterior = lm.isAnterior ?? (lm.fdi % 10 <= 3);
  const canals = lm.canals ?? ["C"];
  const reqIANB = (lm.requiresIANB ?? (lm.jaw === "LowerJaw" && lm.fdi % 10 >= 4)) && tpl.diagnosis !== "sound_monitor";
  const label = lm.label ?? `Diş (${lm.fdi})`;
  const radKey = `${tType}_${tpl.caseType}`;

  return {
    id,
    patientName,
    age,
    toothFamily: lm.key as ToothFamily,
    fdi: lm.fdi,
    toothLabel: label,
    caseType: tpl.caseType,
    cariesLocation: tpl.location,
    isAnterior,
    blackClass: getBlackClass(tpl, isAnterior),
    chiefComplaint: tpl.complaint,
    systemicAlert: isHtn ? "Kontrolsüz Hipertansiyon (178/104 mmHg)" : null,
    requiresPlainAnesthetic: isHtn,
    requiresIANB: reqIANB,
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
    canalNames: canals,
    targetTimeSec: tpl.diagnosis === "sound_monitor" ? 45 : tpl.requiresEndo ? 120 : 95,
    missingLowerFirstMolars: extra?.missingLowerFirstMolars ?? false,
    specialNote: extra?.specialNote ?? null,
  };
}

/** Special patient: Ahmet Başaran — both lower 1st molars (36 & 46) extracted with smooth healed gingiva! */
export function createAhmetBasaranCase(seed?: number, meta?: MouthLandmarksFile | null): DentalCase {
  const s = seed ?? (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
  const rng = mulberry32(s);
  const validPool = getLandmarkPool(meta).filter((lm) => lm.fdi !== 36 && lm.fdi !== 46);
  const lm = validPool[Math.floor(rng() * validPool.length)];
  const cariousTemplates = TEMPLATES.filter((t) => t.diagnosis !== "sound_monitor");
  const tpl = cariousTemplates[Math.floor(rng() * cariousTemplates.length)];
  return buildCaseFrom(
    `vip_ahmet_${s}`,
    "Ahmet Başaran",
    24,
    lm,
    tpl,
    false,
    {
      missingLowerFirstMolars: true,
      specialNote: "Alt 36 & 46 çekilmiş (düz dişeti boşluğu)",
    }
  );
}

export function generateShift(
  daily = false,
  seedOverride?: number,
  meta?: MouthLandmarksFile | null
): DentalCase[] {
  const seed =
    seedOverride ??
    (daily
      ? todaySeed()
      : (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0);
  const rng = mulberry32(seed);
  const allTeeth = getLandmarkPool(meta);

  // Pick 5 diverse teeth across all 4 quadrants (1x, 2x, 3x, 4x) when full 28-tooth bank is available!
  const q1 = shuffle(allTeeth.filter((t) => Math.floor(t.fdi / 10) === 1), rng);
  const q2 = shuffle(allTeeth.filter((t) => Math.floor(t.fdi / 10) === 2), rng);
  const q3 = shuffle(allTeeth.filter((t) => Math.floor(t.fdi / 10) === 3), rng);
  const q4 = shuffle(allTeeth.filter((t) => Math.floor(t.fdi / 10) === 4), rng);
  const selectedTeeth: ToothLandmark[] = [];
  for (const bucket of [q1, q2, q3, q4]) {
    if (bucket.length > 0) selectedTeeth.push(bucket[0]);
  }
  const restPool = shuffle(
    allTeeth.filter((t) => !selectedTeeth.some((s) => s.key === t.key)),
    rng
  );
  while (selectedTeeth.length < 5 && restPool.length > 0) {
    selectedTeeth.push(restPool.shift()!);
  }
  while (selectedTeeth.length < 5) {
    selectedTeeth.push(allTeeth[Math.floor(rng() * allTeeth.length)]);
  }
  const toothPool = shuffle(selectedTeeth, rng);

  // Guarantee variety across pathology/location templates
  const tplPool = shuffle<number>(
    TEMPLATES.map((_, i) => i),
    rng
  ).slice(0, 5);
  const namePool = shuffle<string>(NAMES, rng);

  // 1 guaranteed non-sound case (+ 35% chance for a 2nd) for uncontrolled hypertension trap
  const nonSoundIndices = shuffle(
    tplPool.map((tplIdx, i) => (TEMPLATES[tplIdx].diagnosis !== "sound_monitor" ? i : -1)).filter((i) => i >= 0),
    rng
  );
  const htnSlots = new Set<number>();
  if (nonSoundIndices.length > 0) htnSlots.add(nonSoundIndices[0]);
  if (nonSoundIndices.length > 1 && rng() < 0.35) htnSlots.add(nonSoundIndices[1]);

  const cases: DentalCase[] = [];
  for (let i = 0; i < 5; i++) {
    const lm = toothPool[i];
    const tpl = TEMPLATES[tplPool[i]];
    cases.push(
      buildCaseFrom(
        `case_${seed}_${i + 1}`,
        namePool[i],
        19 + Math.floor(rng() * 44),
        lm,
        tpl,
        htnSlots.has(i)
      )
    );
  }

  // 50% chance to include special patient Ahmet Başaran in one non-36/46 slot
  if (!daily && rng() < 0.5) {
    const validSlots = cases
      .map((c, i) => (c.fdi !== 36 && c.fdi !== 46 ? i : -1))
      .filter((i) => i >= 0);
    if (validSlots.length > 0) {
      const slot = validSlots[Math.floor(rng() * validSlots.length)];
      cases[slot] = createAhmetBasaranCase(seed + 77, meta);
    }
  }

  // Guarantee NO back-to-back repeat of Patient 1 tooth or name on normal starts!
  if (!daily && seedOverride === undefined) {
    try {
      const prev = localStorage.getItem(LAST_FIRST_KEY);
      if (prev) {
        const [prevTooth, prevName] = prev.split("|");
        if (cases[0].toothFamily === prevTooth || cases[0].patientName === prevName) {
          let swapIdx = cases.findIndex(
            (c, i) => i > 0 && c.toothFamily !== prevTooth && c.patientName !== prevName
          );
          if (swapIdx < 0) {
            swapIdx = cases.findIndex((c, i) => i > 0 && c.toothFamily !== prevTooth);
          }
          if (swapIdx > 0) {
            [cases[0], cases[swapIdx]] = [cases[swapIdx], cases[0]];
          }
        }
      }
      localStorage.setItem(LAST_FIRST_KEY, `${cases[0].toothFamily}|${cases[0].patientName}`);
    } catch {
      // Ignore storage errors in restricted/private environments
    }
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
        notes.push(`Alt posterior diş (${c.fdi}) için infiltrasyon değil Mandibular Blok (IANB) gerekir.`);
      } else {
        notes.push("Anestezi protokolü uygun değildi.");
      }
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
        score -= 14;
        notes.push(`${m.canalsTotal - m.canalsFound} kanal ağzı bulunamadı (${c.canalNames.join(", ")}).`);
      }
      if (m.apexHitAccuracy < 0.72) {
        score -= 10;
        notes.push("Apex Locator yeşil 0.0 mm çalışma boyuna tam oturmadı.");
      }
      if (!m.endoIrrigated) {
        score -= 10;
        notes.push("Kanalları NaOCl ile irrige etmeden kapattın.");
      }
      if (!m.endoObturated) {
        score -= 18;
        notes.push("Kanalları Gutta-Percha ile doldurmadan hastayı gönderdin!");
      }
      if (m.compositeFilledPct < 60) {
        score -= 14;
        notes.push("Kanal sonrası giriş kavitesini kompozit ile kapatmadan dişi açık bıraktın!");
      } else if (m.curedPct < 65) {
        score -= 8;
        notes.push("Kanal üstü dolgunun LED ışık polimerizasyonu eksik kaldı.");
      }
      if (!m.occlusionChecked) {
        score -= 5;
        notes.push("Artikülasyon kağıdıyla kapanış kontrolü yapılmadı.");
      }
    } else {
      if (m.unnecessaryEndo) {
        score -= 22;
        notes.push("Vital/reversible dişe gereksiz kanal tedavisi uyguladın!");
      }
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
