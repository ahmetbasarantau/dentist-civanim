export type ToothFamily = "molar_46" | "premolar_14" | "incisor_11";

export type ClinicalCaseType =
  | "sound"
  | "caries_enamel_shallow"
  | "caries_dentin_moderate"
  | "caries_deep_reversible"
  | "caries_pulpal_irreversible"
  | "necrotic_periapical_lesion";

export type StageId =
  | "exam"
  | "anesthesia"
  | "treatment"
  | "grade";

export type DiagnosisId =
  | "sound_monitor"
  | "reversible_pulpitis"
  | "irreversible_pulpitis"
  | "necrotic_apical_periodontitis";

export type AnesthesiaTechnique = "infiltration" | "ianb" | "none";
export type AnesthesiaSolution = "epinephrine" | "plain" | "none";

export type ToolId =
  | "explorer"
  | "cold"
  | "percussion"
  | "fissure_bur"
  | "round_bur"
  | "caries_dye"
  | "etch_bond"
  | "composite"
  | "curing_light"
  | "articulating_paper"
  | "endo_kfile"
  | "endo_irrigate"
  | "gutta_percha";

export type CameraPresetId = "occlusal" | "buccal" | "proximal" | "loupe";

export interface ToothLandmark {
  key: ToothFamily;
  fdi: number;
  jaw: "UpperJaw" | "LowerJaw";
  position: [number, number, number];
  normal: [number, number, number];
  tangent: [number, number, number];
  bitangent: [number, number, number];
  theta: number;
}

export interface MouthLandmarksFile {
  model: string;
  sourceModel?: string;
  tmjPivot: [number, number, number];
  recommendedOpenAngleRad: number;
  landmarks: Record<ToothFamily, ToothLandmark>;
  radiographs: Record<
    string,
    {
      path: string;
      toothFamily: string;
      caseType: string;
      cariesDepthFraction?: number;
      pulpExposure?: boolean;
      periapicalLesion?: boolean;
    }
  >;
}

export interface DentalCase {
  id: string;
  patientName: string;
  age: number;
  toothFamily: ToothFamily;
  fdi: number;
  toothLabel: string;
  caseType: ClinicalCaseType;
  blackClass: "— (Sağlam)" | "Black I" | "Black II" | "Black III" | "Black V";
  chiefComplaint: string;
  systemicAlert: string | null;
  requiresPlainAnesthetic: boolean;
  requiresIANB: boolean;
  isTrap: boolean;
  trapHint: string | null;
  correctDiagnosis: DiagnosisId;
  requiresEndo: boolean;
  radiographPath: string;
  cariesDepthFraction: number;
  hasPeriapicalLesion: boolean;
  // Diagnostic truth
  coldResponse: string;
  percussionResponse: string;
  explorerFinding: string;
  canalNames: string[];
  targetTimeSec: number;
  missingLowerFirstMolars?: boolean;
  specialNote?: string | null;
}

export interface CaseMetrics {
  diagnosisCorrect: boolean;
  anesthesiaCorrect: boolean;
  rubberDamPlaced: boolean;
  cariesRemainingPct: number; // 0 = perfectly clean
  soundRemovedPct: number; // 0 = ultra conservative
  pulpExposed: boolean;
  mtaCapped: boolean;
  compositeFilledPct: number;
  curedPct: number;
  occlusionChecked: boolean;
  highSpotCleared: boolean;
  canalsFound: number;
  canalsTotal: number;
  apexHitAccuracy: number; // 0..1
  endoIrrigated: boolean;
  endoObturated: boolean;
  unnecessaryEndo: boolean;
  painEvents: number;
  elapsedSec: number;
  // For sound monitor trap
  unnecessaryDrillingPct: number;
}

export type LetterGrade = "S" | "A" | "B" | "C" | "F";

export interface CaseEvaluation {
  grade: LetterGrade;
  score: number;
  notes: string[];
  comboDelta: number;
}

export interface ShiftRecord {
  patientName: string;
  toothLabel: string;
  fdi: number;
  grade: LetterGrade | "SKIP";
  score: number;
  skipped: boolean;
  notes: string[];
}
