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
    caseType: "caries_enamel_shallow",
    diagnosis: "reversible_pulpitis",
    requiresEndo: false,
    depth: 0.26,
    hasPA: false,
    blackClass: "Black I",
    complaint: "Fırçalarken hafif koyuluk gördüm, bazen tatlıda hafif sızlıyor.",
    cold: "Hafif, kısa süreli hassasiyet (1–2 sn, vital).",
    perc: "Negatif (−).",
    explorer: "Yüzeyel fissürde hafif takılma, dentin sağlam.",
  },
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

const LAST_FIRST_KEY = "dentist_civanim_last_first";

function buildCaseFrom(
  id: string,
  patientName: string,
  age: number,
  fam: ToothFamily,
  tpl: Template,
  isHtn: boolean,
  extra?: Partial<Pick<DentalCase, "missingLowerFirstMolars" | "specialNote">>
): DentalCase {
  const tInfo = TOOTH_INFO[fam];
  const radKey = `${fam}_${tpl.caseType}`;
  const blackClass: DentalCase["blackClass"] =
    tpl.diagnosis === "sound_monitor"
      ? "— (Sağlam)"
      : fam === "incisor_11"
        ? tpl.caseType === "caries_dentin_moderate" || tpl.caseType === "caries_enamel_shallow"
          ? "Black V"
          : "Black III"
        : tpl.blackClass;

  return {
    id,
    patientName,
    age,
    toothFamily: fam,
    fdi: tInfo.fdi,
    toothLabel: tInfo.label,
    caseType: tpl.caseType,
    blackClass,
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
    missingLowerFirstMolars: extra?.missingLowerFirstMolars ?? false,
    specialNote: extra?.specialNote ?? null,
  };
}

/** Special VIP patient: Ahmet Başaran — both lower 1st molars (36 & 46) extracted with flat gingiva! */
export function createAhmetBasaranCase(seed?: number): DentalCase {
  const s = seed ?? (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
  const rng = mulberry32(s);
  const fam: ToothFamily = rng() < 0.5 ? "premolar_14" : "incisor_11";
  const tplIdx = [0, 1, 2, 3][Math.floor(rng() * 4)];
  const tpl = TEMPLATES[tplIdx];
  return buildCaseFrom(
    `vip_ahmet_${s}`,
    "Ahmet Başaran",
    24,
    fam,
    tpl,
    false,
    {
      missingLowerFirstMolars: true,
      specialNote: "Alt 36 & 46 çekilmiş (düz dişeti boşluğu)",
    }
  );
}

export function generateShift(daily = false, seedOverride?: number): DentalCase[] {
  const seed =
    seedOverride ??
    (daily
      ? todaySeed()
      : (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0);
  const rng = mulberry32(seed);
  const families: ToothFamily[] = ["molar_46", "premolar_14", "incisor_11"];
  const cases: DentalCase[] = [];

  // Balanced & Fisher-Yates shuffled pools so Patient 1 can be molar_46, premolar_14, OR incisor_11!
  const toothPool = shuffle<ToothFamily>(
    [
      "molar_46",
      "premolar_14",
      "incisor_11",
      families[Math.floor(rng() * families.length)],
      families[Math.floor(rng() * families.length)],
    ],
    rng
  );
  const tplPool = shuffle<number>(
    TEMPLATES.map((_, i) => i),
    rng
  ).slice(0, 5);
  const namePool = shuffle<string>(NAMES, rng);

  // Pick 1 guaranteed non-sound case (+ 35% chance for a 2nd) for uncontrolled hypertension trap
  const nonSoundIndices = shuffle(
    tplPool.map((tplIdx, i) => (TEMPLATES[tplIdx].diagnosis !== "sound_monitor" ? i : -1)).filter((i) => i >= 0),
    rng
  );
  const htnSlots = new Set<number>();
  if (nonSoundIndices.length > 0) htnSlots.add(nonSoundIndices[0]);
  if (nonSoundIndices.length > 1 && rng() < 0.35) htnSlots.add(nonSoundIndices[1]);

  for (let i = 0; i < 5; i++) {
    const fam = toothPool[i];
    const tpl = TEMPLATES[tplPool[i]];
    cases.push(
      buildCaseFrom(
        `case_${seed}_${i + 1}`,
        namePool[i],
        19 + Math.floor(rng() * 44),
        fam,
        tpl,
        htnSlots.has(i)
      )
    );
  }

  // 50% chance to include special patient Ahmet Başaran in one non-molar_46 slot
  if (!daily && rng() < 0.5) {
    const upperSlots = cases
      .map((c, i) => (c.toothFamily !== "molar_46" ? i : -1))
      .filter((i) => i >= 0);
    if (upperSlots.length > 0) {
      const slot = upperSlots[Math.floor(rng() * upperSlots.length)];
      cases[slot] = createAhmetBasaranCase(seed + 77);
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
