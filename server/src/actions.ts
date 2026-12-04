// Actions for Aplikasi Litmas.
//
// The format catalog is guru's own database: formats are created in the
// app (name + bab/sections + points) and the Litmas form renders from
// the chosen format's stored structure. Drafts hold the typed points;
// status tracks the paraphrase handoff (isian -> siap -> selesai, with
// the Drive link recorded once the paraphrased document exists).

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { asc, desc, eq } from "drizzle-orm";
import * as schema from "./schema";

// ---------------------------------------------------------------------------
// Shared structure schema: a format is ordered sections (bab), each with
// ordered points. kind "singkat" renders a short input, "poin" a textarea.
// ---------------------------------------------------------------------------

const pointSchema = z.object({
  key: z.string().min(1).max(80),
  label: z.string().trim().min(1, "Label poin wajib diisi.").max(200),
  kind: z.enum(["singkat", "poin"]),
  hint: z.string().max(300).default(""),
});

const sectionSchema = z.object({
  key: z.string().min(1).max(80),
  title: z.string().trim().min(1, "Judul bab wajib diisi.").max(200),
  note: z.string().max(500).default(""),
  points: z.array(pointSchema).max(120),
});

const structureSchema = z
  .array(sectionSchema)
  .min(1, "Format harus punya minimal satu bab.")
  .max(80);

type Point = z.infer<typeof pointSchema>;
type Section = z.infer<typeof sectionSchema>;

function parseStructure(raw: string): Section[] {
  try {
    const parsed = structureSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function parseValues(raw: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === "string") out[k] = v;
      }
      return out;
    }
    return {};
  } catch {
    return {};
  }
}

function countPoints(structure: Section[]): number {
  return structure.reduce((sum, s) => sum + s.points.length, 0);
}

// ---------------------------------------------------------------------------
// Display-split points (guru, 2026-12-01): in "Litmas PB - Format
// Integrasi", Bab III Identitas Orang Tua is typed as sub-fields in the
// form (mirroring how Bab II Identitas Klien is split A–N), but the stored
// format keeps ONE point per parent and stays locked. Sub-values live
// under "<pointKey>.<subKey>"; progress counts the parent point once when
// any sub-field is filled, and at Kirim (submitDraft) the sub-fields are
// joined back into the point's own value as "Label: value" lines so the
// resulting document holds a single point text per parent.
// ---------------------------------------------------------------------------

const SPLIT_SUBFIELDS: Record<string, { key: string; label: string }[]> = {
  ayah: [
    { key: "nama", label: "Nama" },
    { key: "tempat-lahir", label: "Tempat Lahir" },
    { key: "usia", label: "Usia" },
    { key: "pekerjaan", label: "Pekerjaan" },
    { key: "keterangan", label: "Keterangan" },
    { key: "alamat", label: "Alamat" },
    { key: "hp", label: "HP" },
  ],
  ibu: [
    { key: "nama", label: "Nama" },
    { key: "ttl", label: "Tempat/Tanggal Lahir" },
    { key: "pekerjaan", label: "Pekerjaan" },
    { key: "keterangan", label: "Keterangan" },
    { key: "alamat", label: "Alamat" },
    { key: "hp", label: "HP" },
  ],
};

function splitSubs(
  sectionKey: string,
  pointKey: string,
): { key: string; label: string }[] | null {
  if (sectionKey !== "identitas-ortu") return null;
  return SPLIT_SUBFIELDS[pointKey] ?? null;
}

function splitPointFilled(
  values: Record<string, string>,
  pointKey: string,
  subs: { key: string; label: string }[],
): boolean {
  if ((values[pointKey] ?? "").trim().length > 0) return true;
  return subs.some(
    (s) => (values[`${pointKey}.${s.key}`] ?? "").trim().length > 0,
  );
}

function joinSplitPoint(
  values: Record<string, string>,
  pointKey: string,
  subs: { key: string; label: string }[],
): string {
  const lines: string[] = [];
  for (const sub of subs) {
    const v = (values[`${pointKey}.${sub.key}`] ?? "").trim();
    if (v) lines.push(`${sub.label}: ${v}`);
  }
  return lines.join("\n");
}

function countFilled(structure: Section[], values: Record<string, string>): number {
  let filled = 0;
  for (const section of structure) {
    for (const point of section.points) {
      const subs = splitSubs(section.key, point.key);
      const isFilled = subs
        ? splitPointFilled(values, point.key, subs)
        : (values[point.key] ?? "").trim().length > 0;
      if (isFilled) filled += 1;
    }
  }
  return filled;
}

// ---------------------------------------------------------------------------
// Point splits (guru, 2026-12-01): four combined points are split into
// per-aspect points in every format that has them, so each aspect is
// typed (and later paraphrased) on its own:
//   1. "Riwayat Pendidikan Klien" -> Pendidikan Dalam Keluarga (keeps the
//      original point's hint) + Pendidikan Formal + Pendidikan NonFormal.
//   2. "Riwayat Tingkah Laku Klien" (also the "Riwyawat" typo in Format D)
//      -> Relasi Sosial dengan Penjamin dan Keluarga (keeps the original
//      hint), Ketaatan Klien dalam Menjalani Agama, Kebiasaan Klien yang
//      Baik, Kebiasaan Klien yang Buruk, Riwayat Pelanggaran Hukum,
//      Riwayat Penggunaan Rokok, Napza, dan Alkohol. Format Integrasi
//      Litmas PB additionally gets Sikap Klien dalam Bekerja, and —
//      because that format has no separate bakat point while its label
//      and guru's own typing list "bakat dan potensi" as part of this
//      point — a Bakat dan Potensi point, so no typed aspect is lost.
//   3. "Kondisi Ekonomi, Budaya, Pendidikan, dan Lingkungan" -> Kondisi
//      Ekonomi / Budaya / Pendidikan / Lingkungan, each with the hint
//      for its own aspect (derived from the combined point's uraian).
//   4. "Akibat Tindak Pidana ..." -> one point per affected party, like
//      the Tanggapan section: Klien, Orangtua/Keluarga Klien, Korban,
//      Masyarakat. The Akibat point inside Riwayat Tindak Pidana always
//      splits into those four; Akibat points elsewhere (the extra ones
//      in Format C/D/E's Tanggapan section) split into the parties their
//      label names, keeping the "Klien Anak" marker where present.
// The split is a one-time, idempotent data action (splitFormatPoints):
// it rewrites the stored format structures and redistributes any draft
// text typed under a combined point into the new points — numbered
// segments and headed sections are routed by their own headings, so no
// typed word is dropped or reworded.
// ---------------------------------------------------------------------------

type SplitPart = {
  id: string;
  key: string;
  label: string;
  hint: string;
  // Normalized keywords scored against a draft segment's first line.
  match: string[];
};

type SplitPlan = {
  oldKey: string;
  // "headings": draft text is routed by standalone heading lines
  // (Pendidikan). "segments": numbered segments, or single lines when
  // the text has no numbering, routed by keyword score.
  mode: "headings" | "segments";
  parts: SplitPart[];
  // Part ids in the order the original label names them; segments no
  // keyword claims are dealt to still-unclaimed parts in this order.
  labelParties: string[];
};

const HINT_PENDIDIKAN_FORMAL =
  "Uraikan riwayat pendidikan formal Klien — jenjang yang ditempuh, sekolah, prestasi, dan kendalanya.";
const HINT_PENDIDIKAN_NONFORMAL =
  "Uraikan pendidikan nonformal yang pernah diikuti Klien — kursus, pelatihan, pengajian, dan kegiatan lain di luar pendidikan formal.";

function pendidikanPlan(point: Point): SplitPlan {
  const parts: SplitPart[] = [
    {
      id: "keluarga",
      key: "pendidikan-dalam-keluarga",
      label: "Pendidikan Dalam Keluarga",
      hint: point.hint,
      match: [],
    },
    {
      id: "formal",
      key: "pendidikan-formal",
      label: "Pendidikan Formal",
      hint: HINT_PENDIDIKAN_FORMAL,
      match: ["pendidikan formal"],
    },
    {
      id: "nonformal",
      key: "pendidikan-nonformal",
      label: "Pendidikan NonFormal",
      hint: HINT_PENDIDIKAN_NONFORMAL,
      match: ["pendidikan non formal", "pendidikan nonformal"],
    },
  ];
  return { oldKey: point.key, mode: "headings", parts, labelParties: parts.map((p) => p.id) };
}

function tingkahPlan(
  point: Point,
  opts: { integrasi: boolean; hasBakatPoint: boolean },
): SplitPlan {
  const parts: SplitPart[] = [];
  if (opts.integrasi && !opts.hasBakatPoint) {
    parts.push({
      id: "bakat",
      key: "bakat-dan-potensi",
      label: "Bakat dan Potensi",
      hint: "Uraikan kegiatan konkrit yang dapat menggambarkan hobi, minat dan bakat klien.",
      match: ["bakat"],
    });
  }
  parts.push(
    {
      id: "relasi",
      key: "relasi-sosial-penjamin-keluarga",
      label: "Relasi Sosial dengan Penjamin dan Keluarga",
      hint: point.hint,
      match: ["relasi"],
    },
    {
      id: "ketaatan",
      key: "ketaatan-agama-klien",
      label: "Ketaatan Klien dalam Menjalani Agama",
      hint: "Uraikan ketaatan Klien dalam menjalani agama, misalnya pelaksanaan ibadah dan kegiatan keagamaan yang diikuti Klien sehari-hari.",
      match: ["ketaatan", "agama"],
    },
    {
      id: "buruk",
      key: "kebiasaan-klien-buruk",
      label: "Kebiasaan Klien yang Buruk",
      hint: "Uraikan kebiasaan-kebiasaan buruk (negatif) Klien dalam kehidupan sehari-hari, misalnya sikap dan perilaku negatif yang biasa dilakukan Klien.",
      match: ["kebiasaan", "buruk"],
    },
    {
      id: "baik",
      key: "kebiasaan-klien-baik",
      label: "Kebiasaan Klien yang Baik",
      hint: "Uraikan kebiasaan-kebiasaan baik (positif) Klien dalam kehidupan sehari-hari, misalnya sikap dan perilaku positif yang biasa dilakukan Klien.",
      match: ["kebiasaan", "baik"],
    },
  );
  if (opts.integrasi) {
    parts.push({
      id: "sikap",
      key: "sikap-klien-bekerja",
      label: "Sikap Klien dalam Bekerja",
      hint: "Uraikan sikap Klien dalam bekerja, misalnya kedisiplinan, tanggung jawab, dan hubungan Klien dengan rekan kerja maupun atasan.",
      match: ["sikap"],
    });
  }
  parts.push(
    {
      id: "pelanggaran",
      key: "riwayat-pelanggaran-hukum",
      label: "Riwayat Pelanggaran Hukum",
      hint: "Uraikan riwayat pelanggaran hukum yang pernah dilakukan Klien, baik pelanggaran sebelum tindak pidana ini maupun tindak pidana yang dilakukan Klien saat ini.",
      match: ["pelanggaran", "hukum"],
    },
    {
      id: "rokok",
      key: "riwayat-rokok-napza-alkohol",
      label: "Riwayat Penggunaan Rokok, Napza, dan Alkohol",
      hint: "Uraikan riwayat penggunaan rokok, Napza, dan alkohol oleh Klien, misalnya sejak kapan, seberapa sering, dan jenis yang digunakan.",
      match: ["rokok", "napza", "alkohol"],
    },
  );
  // Display order follows the brief (baik before buruk, sikap last in
  // the Integrasi list); matching order above only affects scoring ties.
  const displayOrder = opts.integrasi
    ? ["bakat", "relasi", "ketaatan", "baik", "buruk", "sikap", "pelanggaran", "rokok"]
    : ["relasi", "ketaatan", "baik", "buruk", "pelanggaran", "rokok"];
  const byId = new Map(parts.map((p) => [p.id, p]));
  const ordered = displayOrder
    .map((id) => byId.get(id))
    .filter((p): p is SplitPart => p !== undefined);
  return {
    oldKey: point.key,
    mode: "segments",
    parts: ordered,
    labelParties: ordered.map((p) => p.id),
  };
}

function kondisiPlan(point: Point): SplitPlan {
  const parts: SplitPart[] = [
    {
      id: "ekonomi",
      key: "kondisi-ekonomi",
      label: "Kondisi Ekonomi",
      hint: "Uraikan dengan singkat dan jelas kondisi ekonomi di lingkungan tempat tinggal Klien, misalnya sektor mata pencarian dan tingkat penghasilan masyarakat setempat.",
      match: ["ekonomi"],
    },
    {
      id: "budaya",
      key: "kondisi-budaya",
      label: "Kondisi Budaya",
      hint: "Uraikan dengan singkat dan jelas kondisi budaya di lingkungan tempat tinggal Klien, misalnya etnis, agama, adat istiadat, serta nilai hukum dan keadilan yang hidup dalam masyarakat.",
      match: ["budaya"],
    },
    {
      id: "pendidikan",
      key: "kondisi-pendidikan",
      label: "Kondisi Pendidikan",
      hint: "Uraikan dengan singkat dan jelas kondisi pendidikan di lingkungan tempat tinggal Klien, misalnya tingkat pendidikan masyarakat dan sarana pendidikan yang tersedia.",
      match: ["pendidikan"],
    },
    {
      id: "lingkungan",
      key: "kondisi-lingkungan",
      label: "Kondisi Lingkungan",
      hint: "Uraikan dengan singkat dan jelas kondisi lingkungan tempat tinggal Klien, misalnya keadaan geografis dan kondisi lingkungan sosial di sekitar tempat tinggal Klien.",
      match: ["lingkungan"],
    },
  ];
  return { oldKey: point.key, mode: "segments", parts, labelParties: parts.map((p) => p.id) };
}

const AKIBAT_PARTS: Record<string, Omit<SplitPart, "key">> = {
  klien: {
    id: "klien",
    label: "Akibat Tindak Pidana terhadap Klien",
    hint: "Uraikan secara singkat dan jelas akibat tindak pidana terhadap Klien setelah tindak pidana dilakukan, uraikan juga pengaruh pidana terhadap masa depan Klien.",
    match: ["klien"],
  },
  "klien-anak": {
    id: "klien-anak",
    label: "Akibat Tindak Pidana terhadap Klien Anak",
    hint: "Uraikan secara singkat dan jelas akibat tindak pidana terhadap Klien Anak setelah tindak pidana dilakukan, uraikan juga pengaruh pidana terhadap masa depan Klien Anak.",
    match: ["klien anak", "anak"],
  },
  keluarga: {
    id: "keluarga",
    label: "Akibat Tindak Pidana terhadap Orangtua/Keluarga Klien",
    hint: "Uraikan secara singkat dan jelas akibat tindak pidana terhadap orangtua/keluarga Klien setelah tindak pidana dilakukan.",
    match: ["orangtua", "keluarga"],
  },
  korban: {
    id: "korban",
    label: "Akibat Tindak Pidana terhadap Korban",
    hint: "Uraikan secara singkat dan jelas akibat tindak pidana terhadap korban setelah tindak pidana dilakukan.",
    match: ["korban"],
  },
  masyarakat: {
    id: "masyarakat",
    label: "Akibat Tindak Pidana terhadap Masyarakat",
    hint: "Uraikan secara singkat dan jelas akibat tindak pidana terhadap masyarakat setelah tindak pidana dilakukan.",
    match: ["masyarakat"],
  },
};

function akibatPart(id: string): SplitPart {
  const base = AKIBAT_PARTS[id];
  if (!base) throw new Error(`Pihak akibat tidak dikenal: ${id}`);
  return { ...base, key: `akibat-${id}` };
}

// Party ids named in a label, in the order the label names them.
function akibatLabelParties(normalizedLabelText: string): string[] {
  const found: { id: string; idx: number }[] = [];
  const anakIdx = normalizedLabelText.indexOf("klien anak");
  if (anakIdx >= 0) {
    found.push({ id: "klien-anak", idx: anakIdx });
  } else {
    const klienIdx = normalizedLabelText.indexOf("klien");
    if (klienIdx >= 0) found.push({ id: "klien", idx: klienIdx });
  }
  const orangtuaIdx = normalizedLabelText.indexOf("orangtua");
  const keluargaIdx = normalizedLabelText.indexOf("keluarga");
  const familyIdx =
    orangtuaIdx >= 0 && keluargaIdx >= 0
      ? Math.min(orangtuaIdx, keluargaIdx)
      : Math.max(orangtuaIdx, keluargaIdx);
  if (familyIdx >= 0) found.push({ id: "keluarga", idx: familyIdx });
  const korbanIdx = normalizedLabelText.indexOf("korban");
  if (korbanIdx >= 0) found.push({ id: "korban", idx: korbanIdx });
  const masyarakatIdx = normalizedLabelText.indexOf("masyarakat");
  if (masyarakatIdx >= 0) found.push({ id: "masyarakat", idx: masyarakatIdx });
  found.sort((a, b) => a.idx - b.idx);
  return found.map((f) => f.id);
}

// The five single-party labels the Akibat split produces. A point that
// already carries one of them is already split and must never be split
// again (its label also starts with "akibat tindak pidana").
const AKIBAT_SINGLE_LABELS = new Set([
  "akibat tindak pidana terhadap klien",
  "akibat tindak pidana terhadap klien anak",
  "akibat tindak pidana terhadap orangtua keluarga klien",
  "akibat tindak pidana terhadap korban",
  "akibat tindak pidana terhadap masyarakat",
]);

function akibatPlan(point: Point, sectionTitleNorm: string): SplitPlan {
  const labelNorm = normalizeLabel(point.label);
  const labelParties = akibatLabelParties(labelNorm);
  const isMain = sectionTitleNorm === "riwayat tindak pidana";
  const ids = isMain
    ? ["klien", "keluarga", "korban", "masyarakat"]
    : labelParties;
  return {
    oldKey: point.key,
    mode: "segments",
    parts: ids.map(akibatPart),
    labelParties: labelParties.length > 0 ? labelParties : ids,
  };
}

// Builds the split plans for one format and returns the rewritten
// structure. Plans carry resolved (format-unique) point keys, so the
// same plans drive the draft-value redistribution.
function planFormatSplits(
  format: { id: number; name: string },
  structure: Section[],
): { structure: Section[]; plans: SplitPlan[] } {
  const usedKeys = new Set<string>();
  for (const section of structure) {
    for (const point of section.points) usedKeys.add(point.key);
  }
  const hasBakatPoint = structure.some((s) =>
    s.points.some((p) => {
      const n = normalizeLabel(p.label);
      return n === "minat dan bakat" || n === "bakat dan potensi";
    }),
  );
  const integrasi =
    format.id === 1 || normalizeLabel(format.name).includes("format integrasi");
  const plans: SplitPlan[] = [];

  const resolveKeys = (plan: SplitPlan): SplitPlan => ({
    ...plan,
    parts: plan.parts.map((part) => {
      let key = part.key;
      let n = 2;
      while (usedKeys.has(key)) {
        key = `${part.key}-${n}`;
        n += 1;
      }
      usedKeys.add(key);
      return { ...part, key };
    }),
  });

  const nextStructure = structure.map((section) => {
    const sectionNorm = normalizeLabel(section.title);
    const nextPoints: Point[] = [];
    for (const point of section.points) {
      const norm = normalizeLabel(point.label);
      let plan: SplitPlan | null = null;
      if (norm === "riwayat pendidikan klien" || norm.startsWith("riwayat pendidikan klien ")) {
        plan = pendidikanPlan(point);
      } else if (
        norm === "riwayat tingkah laku klien" ||
        norm.startsWith("riwayat tingkah laku klien ") ||
        norm === "riwyawat tingkah laku klien" ||
        norm.startsWith("riwyawat tingkah laku klien ")
      ) {
        plan = tingkahPlan(point, { integrasi, hasBakatPoint });
      } else if (norm === "kondisi ekonomi budaya pendidikan dan lingkungan") {
        plan = kondisiPlan(point);
      } else if (
        norm.startsWith("akibat tindak pidana") &&
        !AKIBAT_SINGLE_LABELS.has(norm)
      ) {
        const candidate = akibatPlan(point, sectionNorm);
        // Only a genuinely combined point (2+ parties) is split; a
        // single-party Akibat point is already in its final shape.
        if (candidate.parts.length >= 2) plan = candidate;
      }
      if (!plan) {
        nextPoints.push(point);
        continue;
      }
      const resolved = resolveKeys(plan);
      plans.push(resolved);
      for (const part of resolved.parts) {
        nextPoints.push({
          key: part.key,
          label: part.label,
          kind: point.kind,
          hint: part.hint,
        });
      }
    }
    return { ...section, points: nextPoints };
  });

  return { structure: nextStructure, plans };
}

// Splits a combined point's typed text into numbered segments (the
// leading "1." markers are dropped — each segment becomes its own
// point now). Text without numbering falls back to one segment per line.
function splitSegments(raw: string): string[] {
  const lines = raw.split("\n");
  const numbered = /^\s*\d+\s*[.)]\s+/;
  if (!lines.some((l) => numbered.test(l))) {
    return lines.map((l) => l.trim()).filter((l) => l.length > 0);
  }
  const segments: string[] = [];
  let current: string[] = [];
  for (const line of lines) {
    const m = numbered.exec(line);
    if (m) {
      if (current.length > 0) segments.push(current.join("\n"));
      current = [line.slice(m[0].length)];
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) segments.push(current.join("\n"));
  return segments.map((s) => s.trim()).filter((s) => s.length > 0);
}

function segmentScore(segment: string, part: SplitPart): number {
  const firstLine = (segment.split("\n")[0] ?? "").toLowerCase();
  let score = 0;
  for (const keyword of part.match) {
    if (firstLine.includes(keyword)) score += 1;
  }
  return score;
}

// Routes one combined point's typed text into its split parts. Text is
// only ever moved, never reworded; a segment no heading claims is dealt
// to the first still-unclaimed part in the original label's party order.
function redistributeValue(
  plan: SplitPlan,
  raw: string,
): Record<string, string> {
  const buckets = new Map<string, string[]>();
  const add = (partKey: string, text: string) => {
    const clean = text.trim();
    if (!clean) return;
    const list = buckets.get(partKey) ?? [];
    list.push(clean);
    buckets.set(partKey, list);
  };
  const partById = new Map(plan.parts.map((p) => [p.id, p]));

  if (plan.mode === "headings") {
    const first = plan.parts[0];
    if (!first) return {};
    let current: SplitPart = first;
    for (const line of raw.split("\n")) {
      const norm = normalizeLabel(line);
      const headingPart = plan.parts.find(
        (p) => p.match.length > 0 && p.match.includes(norm),
      );
      if (headingPart) {
        current = headingPart;
        continue;
      }
      add(current.key, line);
    }
  } else {
    const segments = splitSegments(raw);
    const assigned: (SplitPart | null)[] = segments.map((segment) => {
      let best: SplitPart | null = null;
      let bestScore = 0;
      for (const part of plan.parts) {
        const score = segmentScore(segment, part);
        if (score > bestScore) {
          bestScore = score;
          best = part;
        }
      }
      return best;
    });
    const targeted = new Set<string>();
    assigned.forEach((part) => {
      if (part) targeted.add(part.id);
    });
    segments.forEach((segment, i) => {
      let part = assigned[i] ?? null;
      if (!part) {
        const fallbackId =
          plan.labelParties.find((id) => !targeted.has(id)) ??
          plan.labelParties[plan.labelParties.length - 1] ??
          plan.parts[0]?.id;
        part = fallbackId ? (partById.get(fallbackId) ?? null) : null;
        if (part) targeted.add(part.id);
      }
      if (part) add(part.key, segment);
      else if (plan.parts[0]) add(plan.parts[0].key, segment);
    });
  }

  const out: Record<string, string> = {};
  for (const [key, texts] of buckets) {
    const joined = texts.join("\n").trim();
    if (joined) out[key] = joined.slice(0, MAX_POINT_VALUE);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Impor Word: the client reads a .docx and sends its structure as flat
// blocks (headings, paragraphs, tables). The server matches each block's
// heading to a point of the chosen format with tolerant label matching,
// fills a new draft, and reports whatever could not be matched so guru
// can place it manually (placeImportBlock) instead of losing it.
// ---------------------------------------------------------------------------

type FlatPoint = {
  key: string;
  label: string;
  norm: string;
  kind: "singkat" | "poin";
  sectionTitle: string;
};

function normalizeLabel(raw: string): string {
  let s = raw.toLowerCase();
  s = s.replace(/\(isi\)/g, " ");
  s = s.replace(/[.,;:()"“”'’/\\-]/g, " ");
  s = s.replace(/\s+/g, " ").trim();
  // Strip a leading list marker ("1 nama", "a nama", "iv nama", ...).
  s = s.replace(/^(\d+|[a-z]|i{1,3}|iv|v|vi{0,3}|ix|x)\s+/, "");
  return s.trim();
}

// 0..1 similarity between a document heading and a point label. Prefix /
// substring containment scores high so "Riwayat Kelahiran" matches
// "Riwayat Kelahiran, Pertumbuhan, dan Perkembangan Klien".
function labelScore(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) return 0.95;
  const ta = new Set(a.split(" "));
  const tb = new Set(b.split(" "));
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter += 1;
  if (inter === 0) return 0;
  const jaccard = inter / (ta.size + tb.size - inter);
  const containment = inter / Math.min(ta.size, tb.size);
  return Math.max(jaccard, containment * 0.9);
}

function bestPoint(
  norm: string,
  points: FlatPoint[],
  threshold: number,
): FlatPoint | null {
  let best: FlatPoint | null = null;
  let bestScore = 0;
  for (const point of points) {
    const score = labelScore(norm, point.norm);
    if (score > bestScore) {
      bestScore = score;
      best = point;
    }
  }
  return bestScore >= threshold ? best : null;
}

const importItemSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("heading"), text: z.string().max(500) }),
  z.object({ type: z.literal("paragraph"), text: z.string().max(20000) }),
  z.object({
    type: z.literal("table"),
    rows: z.array(z.array(z.string().max(5000)).max(24)).max(300),
  }),
]);

type ImportItem = z.infer<typeof importItemSchema>;

type ImportBlock = {
  heading: string;
  lines: string[];
  tables: string[][][];
};

function groupImportBlocks(items: ImportItem[]): ImportBlock[] {
  const blocks: ImportBlock[] = [];
  let current: ImportBlock | null = null;
  const ensure = (): ImportBlock => {
    if (!current) {
      current = { heading: "", lines: [], tables: [] };
      blocks.push(current);
    }
    return current;
  };
  for (const item of items) {
    if (item.type === "heading") {
      current = { heading: item.text.trim(), lines: [], tables: [] };
      blocks.push(current);
    } else if (item.type === "paragraph") {
      const block = ensure();
      for (const line of item.text.split("\n")) {
        const trimmed = line.trim();
        if (trimmed) block.lines.push(trimmed);
      }
    } else {
      ensure().tables.push(item.rows);
    }
  }
  return blocks;
}

const MAX_POINT_VALUE = 20000;

function appendValue(values: Record<string, string>, key: string, text: string) {
  const clean = text.trim();
  if (!clean) return;
  const existing = (values[key] ?? "").trim();
  const joined = existing ? `${existing}\n\n${clean}` : clean;
  values[key] = joined.slice(0, MAX_POINT_VALUE);
}

// ---------------------------------------------------------------------------
// Background preference: stored as one settings row. The uploaded image
// itself lives in blob storage; only its key is kept in the settings JSON.
// ---------------------------------------------------------------------------

const BACKGROUND_KEY = "background";
const BACKGROUND_BLOB_KEY = "background/image";
const BACKGROUND_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];

type BackgroundPref = {
  mode: "bawaan" | "warna" | "gambar";
  color: string | null;
  hasImage: boolean;
};

const backgroundResponse = z.object({
  mode: z.enum(["bawaan", "warna", "gambar"]),
  color: z.string().nullable(),
  image_url: z.string().nullable(),
});

async function readBackgroundPref(ctx: Ctx): Promise<BackgroundPref> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.settings)
    .where(eq(schema.settings.key, BACKGROUND_KEY))
    .limit(1);
  const fallback: BackgroundPref = { mode: "bawaan", color: null, hasImage: false };
  const raw = rows[0]?.value;
  if (!raw) return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const p = parsed as Record<string, unknown>;
      return {
        mode:
          p.mode === "warna" || p.mode === "gambar" || p.mode === "bawaan"
            ? p.mode
            : "bawaan",
        color: typeof p.color === "string" ? p.color : null,
        hasImage: p.hasImage === true,
      };
    }
  } catch {
    // fall through to the default background
  }
  return fallback;
}

async function backgroundPayload(
  ctx: Ctx,
): Promise<z.infer<typeof backgroundResponse>> {
  const pref = await readBackgroundPref(ctx);
  return {
    mode: pref.mode,
    color: pref.color,
    image_url: pref.hasImage ? await ctx.blobs.getUrl(BACKGROUND_BLOB_KEY) : null,
  };
}

const okResponse = z.object({ ok: z.literal(true) });

const formatSummary = z.object({
  id: z.number(),
  name: z.string(),
  description: z.string(),
  sections: z.number(),
  points: z.number(),
  updated_at: z.string(),
});

const formatDetail = z.object({
  id: z.number(),
  name: z.string(),
  description: z.string(),
  structure: structureSchema,
  updated_at: z.string(),
});

export const Actions = {
  listFormats: defineAction({
    description:
      "Lists every Litmas format in the format database, with section and point counts.",
    request: z.object({}),
    response: z.object({ formats: z.array(formatSummary) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.formats)
        .orderBy(asc(schema.formats.id));
      return {
        formats: rows.map((row) => {
          const structure = parseStructure(row.structure);
          return {
            id: row.id,
            name: row.name,
            description: row.description,
            sections: structure.length,
            points: countPoints(structure),
            updated_at: row.updatedAt.toISOString(),
          };
        }),
      };
    },
  }),

  getFormat: defineAction({
    description: "Returns one format with its full section and point structure.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ format: formatDetail }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.formats)
        .where(eq(schema.formats.id, args.id))
        .limit(1);
      const row = rows[0];
      if (!row) throw new Error("Format tidak ditemukan.");
      return {
        format: {
          id: row.id,
          name: row.name,
          description: row.description,
          structure: parseStructure(row.structure),
          updated_at: row.updatedAt.toISOString(),
        },
      };
    },
  }),

  createFormat: defineAction({
    description:
      "Creates a new Litmas format (name, description, sections with points) in the format database.",
    request: z.object({
      name: z.string().trim().min(1, "Nama format wajib diisi.").max(120),
      description: z.string().max(500).default(""),
      structure: structureSchema,
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const result = await db
        .insert(schema.formats)
        .values({
          name: args.name,
          description: args.description,
          structure: JSON.stringify(args.structure),
        })
        .returning({ id: schema.formats.id });
      const inserted = result[0];
      if (!inserted) throw new Error("Format gagal dibuat.");
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  updateFormat: defineAction({
    description:
      "Replaces a format's name, description, and full section/point structure.",
    request: z.object({
      id: z.number().int().positive(),
      name: z.string().trim().min(1, "Nama format wajib diisi.").max(120),
      description: z.string().max(500).default(""),
      structure: structureSchema,
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.formats)
        .set({
          name: args.name,
          description: args.description,
          structure: JSON.stringify(args.structure),
          updatedAt: new Date(),
        })
        .where(eq(schema.formats.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  deleteFormat: defineAction({
    description:
      "Deletes a format and every Litmas draft that uses it.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.drafts)
        .where(eq(schema.drafts.formatId, args.id));
      await db.delete(schema.formats).where(eq(schema.formats.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  listDrafts: defineAction({
    description:
      "Lists Litmas drafts, newest updated first, with format name, fill progress, and status.",
    request: z.object({}),
    response: z.object({
      drafts: z.array(
        z.object({
          id: z.number(),
          format_id: z.number(),
          format_name: z.string(),
          client_name: z.string(),
          status: z.enum(["isian", "siap", "selesai"]),
          drive_url: z.string().nullable(),
          drive_folder_url: z.string().nullable(),
          submitted_at: z.string().nullable(),
          process_requested_at: z.string().nullable(),
          filled: z.number(),
          total: z.number(),
          updated_at: z.string(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const draftRows = await db
        .select()
        .from(schema.drafts)
        .orderBy(desc(schema.drafts.updatedAt));
      const formatRows = await db.select().from(schema.formats);
      const formatById = new Map(formatRows.map((f) => [f.id, f]));
      return {
        drafts: draftRows.map((row) => {
          const format = formatById.get(row.formatId);
          const structure = format ? parseStructure(format.structure) : [];
          const values = parseValues(row.values);
          return {
            id: row.id,
            format_id: row.formatId,
            format_name: format?.name ?? "(format terhapus)",
            client_name: row.clientName,
            status: row.status,
            drive_url: row.driveUrl,
            drive_folder_url: row.driveFolderUrl,
            submitted_at: row.submittedAt ? row.submittedAt.toISOString() : null,
            process_requested_at: row.processRequestedAt
              ? row.processRequestedAt.toISOString()
              : null,
            filled: countFilled(structure, values),
            total: countPoints(structure),
            updated_at: row.updatedAt.toISOString(),
          };
        }),
      };
    },
  }),

  createDraft: defineAction({
    description:
      "Starts a new empty Litmas draft for the given format and returns its id.",
    request: z.object({ formatId: z.number().int().positive() }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const formats = await db
        .select({ id: schema.formats.id })
        .from(schema.formats)
        .where(eq(schema.formats.id, args.formatId))
        .limit(1);
      if (!formats[0]) throw new Error("Format tidak ditemukan.");
      const result = await db
        .insert(schema.drafts)
        .values({ formatId: args.formatId })
        .returning({ id: schema.drafts.id });
      const inserted = result[0];
      if (!inserted) throw new Error("Litmas gagal dibuat.");
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  getDraft: defineAction({
    description:
      "Returns one Litmas draft (client name, typed values, status) together with its format's structure.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      draft: z.object({
        id: z.number(),
        format_id: z.number(),
        client_name: z.string(),
        status: z.enum(["isian", "siap", "selesai"]),
        drive_url: z.string().nullable(),
        drive_folder_url: z.string().nullable(),
        submitted_at: z.string().nullable(),
        process_requested_at: z.string().nullable(),
        values: z.record(z.string(), z.string()),
        updated_at: z.string(),
      }),
      format: formatDetail,
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const draftRows = await db
        .select()
        .from(schema.drafts)
        .where(eq(schema.drafts.id, args.id))
        .limit(1);
      const draft = draftRows[0];
      if (!draft) throw new Error("Litmas tidak ditemukan.");
      const formatRows = await db
        .select()
        .from(schema.formats)
        .where(eq(schema.formats.id, draft.formatId))
        .limit(1);
      const format = formatRows[0];
      if (!format) throw new Error("Format untuk Litmas ini sudah terhapus.");
      return {
        draft: {
          id: draft.id,
          format_id: draft.formatId,
          client_name: draft.clientName,
          status: draft.status,
          drive_url: draft.driveUrl,
          drive_folder_url: draft.driveFolderUrl,
          submitted_at: draft.submittedAt ? draft.submittedAt.toISOString() : null,
          process_requested_at: draft.processRequestedAt
            ? draft.processRequestedAt.toISOString()
            : null,
          values: parseValues(draft.values),
          updated_at: draft.updatedAt.toISOString(),
        },
        format: {
          id: format.id,
          name: format.name,
          description: format.description,
          structure: parseStructure(format.structure),
          updated_at: format.updatedAt.toISOString(),
        },
      };
    },
  }),

  saveDraft: defineAction({
    description:
      "Saves a draft's client name and all typed point values (autosave).",
    request: z.object({
      id: z.number().int().positive(),
      clientName: z.string().max(200),
      values: z.record(z.string().max(100), z.string().max(20000)),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.drafts)
        .set({
          clientName: args.clientName,
          values: JSON.stringify(args.values),
          updatedAt: new Date(),
        })
        .where(eq(schema.drafts.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  submitDraft: defineAction({
    description:
      "The Kirim step: sends a filled Litmas for paraphrasing. Requires the client name and at least one filled point; records the submission time and moves the draft to siap.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      ok: z.literal(true),
      submitted_at: z.string(),
      filled: z.number(),
      total: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const draftRows = await db
        .select()
        .from(schema.drafts)
        .where(eq(schema.drafts.id, args.id))
        .limit(1);
      const draft = draftRows[0];
      if (!draft) throw new Error("Litmas tidak ditemukan.");
      if (!draft.clientName.trim()) {
        throw new Error("Isi nama klien dulu sebelum mengirim.");
      }
      const formatRows = await db
        .select()
        .from(schema.formats)
        .where(eq(schema.formats.id, draft.formatId))
        .limit(1);
      const format = formatRows[0];
      if (!format) throw new Error("Format untuk Litmas ini sudah terhapus.");
      const structure = parseStructure(format.structure);
      const values = parseValues(draft.values);
      const filled = countFilled(structure, values);
      const total = countPoints(structure);
      if (filled === 0) {
        throw new Error("Isi minimal satu poin dulu sebelum mengirim.");
      }
      // Display-split points (Bab III Identitas Orang Tua): join the
      // sub-fields back into the point's own text, so the document that
      // gets built from this submission holds one point per parent,
      // exactly as the locked format defines. The sub-values stay stored
      // alongside, so reopening the draft shows the split form again.
      const nextValues = { ...values };
      let joinedAny = false;
      for (const section of structure) {
        for (const point of section.points) {
          const subs = splitSubs(section.key, point.key);
          if (!subs) continue;
          const hasSubKeys = subs.some((s) =>
            Object.prototype.hasOwnProperty.call(
              values,
              `${point.key}.${s.key}`,
            ),
          );
          if (hasSubKeys) {
            nextValues[point.key] = joinSplitPoint(values, point.key, subs);
            joinedAny = true;
          }
        }
      }
      const now = new Date();
      await db
        .update(schema.drafts)
        .set({
          status: "siap",
          submittedAt: now,
          // A fresh send supersedes any earlier "Proses sekarang" press.
          processRequestedAt: null,
          updatedAt: now,
          ...(joinedAny ? { values: JSON.stringify(nextValues) } : {}),
        })
        .where(eq(schema.drafts.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const, submitted_at: now.toISOString(), filled, total };
    },
  }),

  requestProcessing: defineAction({
    description:
      "The \"Proses sekarang\" button (guru, 2026-12-03): instead of waiting for a periodic check, guru presses this on a submitted (siap) Litmas and the assistant starts paraphrasing it right away. Records the request time on the draft and starts the processing task, which paraphrases, builds the .docx, uploads it to Drive, and marks the draft selesai via setDraftStatus. A press repeated within 30 minutes of the previous one is treated as the same request.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      ok: z.literal(true),
      requested_at: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const draftRows = await db
        .select()
        .from(schema.drafts)
        .where(eq(schema.drafts.id, args.id))
        .limit(1);
      const draft = draftRows[0];
      if (!draft) throw new Error("Litmas tidak ditemukan.");
      if (draft.status === "isian") {
        throw new Error(
          "Litmas ini belum dikirim. Tekan Kirim dulu, baru Proses sekarang.",
        );
      }
      if (draft.status === "selesai") {
        throw new Error("Litmas ini sudah selesai diproses ke Drive.");
      }
      const now = new Date();
      // A repeat press while the previous request is still fresh is the
      // same request — processing is already under way.
      const previous = draft.processRequestedAt;
      if (previous && now.getTime() - previous.getTime() < 30 * 60 * 1000) {
        return { ok: true as const, requested_at: previous.toISOString() };
      }
      await db
        .update(schema.drafts)
        .set({ processRequestedAt: now, updatedAt: now })
        .where(eq(schema.drafts.id, args.id));
      const message = [
        "Proses sekarang draf Litmas yang sudah terkirim di aplikasi simsalabim (slug artifact: aplikasi-litmas) — guru baru saja menekan tombol “Proses sekarang”, jadi kerjakan langsung sekarang, jangan menunggu jadwal keliling.",
        "",
        `- Draf id: ${draft.id}. Ambil isinya dengan aksi getDraft pada artifact aplikasi-litmas.`,
        "- Parafrasekan setiap poin yang terisi mengikuti standar parafrase baru yang disepakati guru 3 Des 2026 — baca skill litmas_paraphrase (~/workspace/custom-skills/litmas_paraphrase/SKILL.md) + humanizer-narasi, ejaan baku KBBI: jalan tengah, panjang mengikuti isi — poin sederhana 1–2 kalimat, poin sedang 2–3 kalimat dengan alur, poin kompleks 3–5 kalimat dengan penanda perubahan dan alur mengalir (dulu–kemudian, urutan, sebab–akibat yang sudah ada di masukan); tanpa menambah fakta; poin Identitas disalin apa adanya.",
        "- Penyebutan subjek: “Klien” kapital, “Klien Anak” untuk anak yang berhadapan dengan hukum, “Penjamin” untuk pihak penjamin. Jumlah ditulis dengan terbilang dalam kurung; uang ditulis “Rp. 5.000.000,00” (titik dan spasi, dua desimal) dengan terbilang untuk jumlah kunci.",
        "- Jangan tutup poin fakta dengan simpulan analitis — parafrase berhenti pada fakta yang diberikan; analisis hanya di bab Analisis/Kesimpulan.",
        "- Boleh menambah poin positif yang sejalan dengan fakta hanya bila masukan tidak mengandung poin negatif; tetap dilarang menambah fakta konkret baru (nama, tanggal, tempat, peristiwa, tindakan spesifik). Hindari penilaian suasana yang terlalu opini dan keterangan empati (mis. “turut prihatin”) — hapus dari parafrase.",
        "- Susun kalimat dari makro ke mikro (gambaran umum dulu, lalu yang lebih spesifik); buat antar-kalimat padu dengan kata rujuk ke kalimat sebelumnya; boleh mengubah urutan kalimat di dalam satu poin agar lebih nyambung (urutan poin dan subpoin tetap); pakai penghubung netral, hindari penghubung penekanan bernilai seperti “bahkan”.",
        "- Bila judul subpoin sudah menyebut subjeknya, mulai jawaban langsung dengan subjek itu tanpa kalimat pembuka yang mengulang judul; jangan ulangi kata kunci judul poin di dalam jawaban (pakai sinonim atau langsung ke fakta).",
        "- Buat berkas .docx hasilnya (skrip ~/workspace/litmas-format-19/build_result_docx.py seperti pemrosesan biasa) dengan nama “<nama format> - <nama klien>.docx”, lalu unggah ke folder Drive program yang sesuai dengan formatnya; bila berkas dengan nama sama sudah ada, timpa berkas yang sama itu.",
        `- Terakhir tandai draf selesai dengan memanggil aksi setDraftStatus pada artifact aplikasi-litmas: id ${draft.id}, status "selesai", driveUrl = tautan berkas, driveFolderUrl = tautan folder Drive tempat berkas itu diunggah (WAJIB diisi — tanpa itu tombol “Buka Folder Drive” di aplikasi tidak berfungsi).`,
        "- Bila draf ternyata sudah berstatus selesai saat dibaca, jangan proses ulang — cukup berhenti.",
      ].join("\n");
      const started = await ctx.agent.spawnTask(message, {
        expectsAction: "setDraftStatus",
        dedupeKey: `litmas-proses-${draft.id}-${now.getTime()}`,
      });
      if (!started.ok) {
        // Roll the stamp back so the button can be pressed again.
        await db
          .update(schema.drafts)
          .set({ processRequestedAt: null })
          .where(eq(schema.drafts.id, args.id));
        throw new Error(
          "Permintaan proses belum bisa dimulai. Coba lagi sebentar lagi.",
        );
      }
      ctx.invalidateQueries();
      return { ok: true as const, requested_at: now.toISOString() };
    },
  }),

  setDraftStatus: defineAction({
    description:
      "Moves a draft between isian (being typed), siap (ready to be paraphrased), and selesai (paraphrased to Drive, with the Drive file link and the Drive folder link).",
    request: z.object({
      id: z.number().int().positive(),
      status: z.enum(["isian", "siap", "selesai"]),
      driveUrl: z.string().url().max(1000).optional(),
      driveFolderUrl: z.string().url().max(1000).optional(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.drafts)
        .set({
          status: args.status,
          ...(args.driveUrl !== undefined ? { driveUrl: args.driveUrl } : {}),
          ...(args.driveFolderUrl !== undefined
            ? { driveFolderUrl: args.driveFolderUrl }
            : {}),
          // Withdrawing a submission (back to isian) clears its send time;
          // the Kirim step (submitDraft) is what sets it. Finishing
          // (selesai) or withdrawing also clears any "Proses sekarang"
          // request stamp.
          ...(args.status === "isian" ? { submittedAt: null } : {}),
          ...(args.status === "isian" || args.status === "selesai"
            ? { processRequestedAt: null }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(schema.drafts.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  getBackground: defineAction({
    description:
      "Returns the saved app background preference: default, a solid color, or the uploaded image URL.",
    request: z.object({}),
    response: backgroundResponse,
    async handler(ctx): Promise<z.infer<typeof backgroundResponse>> {
      return await backgroundPayload(ctx);
    },
  }),

  setBackground: defineAction({
    description:
      "Saves the app background preference: back to default, a solid color, or an uploaded image (sent as base64, downscaled by the client).",
    request: z.object({
      mode: z.enum(["bawaan", "warna", "gambar"]),
      color: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/, "Warna harus dalam format #RRGGBB.")
        .optional(),
      image: z
        .object({
          dataBase64: z.string().min(1).max(14_000_000),
          mimeType: z.string().max(60),
        })
        .optional(),
    }),
    response: backgroundResponse,
    async handler(ctx, args): Promise<z.infer<typeof backgroundResponse>> {
      const db = ctx.db<typeof schema>();
      const current = await readBackgroundPref(ctx);
      let hasImage = current.hasImage;

      if (args.mode === "warna" && !args.color) {
        throw new Error("Pilih warna latar dulu.");
      }
      if (args.mode === "gambar") {
        if (args.image) {
          if (!BACKGROUND_IMAGE_TYPES.includes(args.image.mimeType)) {
            throw new Error("Berkas harus berupa gambar (JPG, PNG, WebP, atau GIF).");
          }
          const bytes = Buffer.from(args.image.dataBase64, "base64");
          if (bytes.length === 0) {
            throw new Error("Gambar tidak terbaca. Coba unggah lagi.");
          }
          await ctx.blobs.put(BACKGROUND_BLOB_KEY, bytes, {
            contentType: args.image.mimeType,
          });
          hasImage = true;
        } else if (!hasImage) {
          throw new Error("Unggah gambar dulu untuk memakai latar gambar.");
        }
      }

      const pref: BackgroundPref = {
        mode: args.mode,
        color: args.mode === "warna" ? (args.color ?? null) : current.color,
        hasImage,
      };
      await db
        .insert(schema.settings)
        .values({ key: BACKGROUND_KEY, value: JSON.stringify(pref) })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: JSON.stringify(pref) },
        });
      ctx.invalidateQueries();
      return await backgroundPayload(ctx);
    },
  }),

  importDocxDraft: defineAction({
    description:
      "Imports a Word document's extracted blocks into a new draft of the chosen format: headings are matched tolerantly to the format's points, two-column tables are mapped row by row, the client name is detected when present, and unmatched parts are returned for manual placement.",
    request: z.object({
      formatId: z.number().int().positive(),
      fileName: z.string().max(300).default(""),
      items: z.array(importItemSchema).max(3000),
    }),
    response: z.object({
      draft_id: z.number(),
      client_name: z.string(),
      filled: z.number(),
      total: z.number(),
      matched: z.array(
        z.object({ heading: z.string(), point_label: z.string() }),
      ),
      unmatched: z.array(z.object({ heading: z.string(), text: z.string() })),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const formatRows = await db
        .select()
        .from(schema.formats)
        .where(eq(schema.formats.id, args.formatId))
        .limit(1);
      const format = formatRows[0];
      if (!format) throw new Error("Format tidak ditemukan.");
      const structure = parseStructure(format.structure);
      const points: FlatPoint[] = [];
      for (const section of structure) {
        for (const point of section.points) {
          points.push({
            key: point.key,
            label: point.label,
            norm: normalizeLabel(point.label),
            kind: point.kind,
            sectionTitle: section.title,
          });
        }
      }
      const sectionNorms = new Set(
        structure.map((s) => normalizeLabel(s.title)),
      );

      const values: Record<string, string> = {};
      const matched: { heading: string; point_label: string }[] = [];
      const unmatched: { heading: string; text: string }[] = [];
      let clientName = "";

      const noteMatched = (heading: string, point: FlatPoint) => {
        if (!matched.some((m) => m.point_label === point.label)) {
          matched.push({ heading, point_label: point.label });
        }
      };

      // "Label : value" line inside a block: routed to its own point when
      // the label clearly matches one (typical for typed Identitas lines).
      const LABEL_VALUE = /^([^:]{2,60}):\s*(.+)$/;
      const routeLabelValueLines = (
        lines: string[],
        ownPoint: FlatPoint | null,
      ): string[] => {
        const rest: string[] = [];
        for (const line of lines) {
          const m = LABEL_VALUE.exec(line);
          const labelPart = m?.[1];
          const valuePart = m?.[2];
          if (labelPart && valuePart) {
            const target = bestPoint(normalizeLabel(labelPart), points, 0.85);
            if (target && target.key !== ownPoint?.key) {
              appendValue(values, target.key, valuePart);
              noteMatched(labelPart.trim(), target);
              continue;
            }
          }
          rest.push(line);
        }
        return rest;
      };

      for (const block of groupImportBlocks(args.items)) {
        const headingNorm = normalizeLabel(block.heading);

        // Tables first: two-column tables map row label -> point; wider
        // tables (e.g. Susunan Keluarga) become text under this block.
        let tableText = "";
        for (const rows of block.tables) {
          const maxCols = rows.reduce((n, r) => Math.max(n, r.length), 0);
          if (maxCols <= 2) {
            for (const row of rows) {
              const label = (row[0] ?? "").trim();
              const value = (row[1] ?? "").trim();
              if (!label && !value) continue;
              const rowNorm = normalizeLabel(label);
              if (
                !clientName &&
                (rowNorm === "nama" ||
                  rowNorm === "nama lengkap" ||
                  rowNorm === "nama klien")
              ) {
                clientName = value.split("\n")[0]?.trim() ?? "";
              }
              const target = label
                ? bestPoint(rowNorm, points, 0.5)
                : null;
              if (target && value) {
                appendValue(values, target.key, value);
                noteMatched(label, target);
              } else if (value) {
                unmatched.push({
                  heading: label ? `Tabel — ${label}` : "Tabel",
                  text: value,
                });
              }
            }
          } else {
            const rendered = rows
              .map((r) => r.map((c) => c.trim()).filter(Boolean).join(" | "))
              .filter(Boolean)
              .join("\n");
            if (rendered) tableText = tableText ? `${tableText}\n${rendered}` : rendered;
          }
        }

        const ownPoint = block.heading
          ? bestPoint(headingNorm, points, 0.5)
          : null;
        const restLines = routeLabelValueLines(block.lines, ownPoint);
        const content = [restLines.join("\n"), tableText]
          .filter(Boolean)
          .join("\n");

        if (ownPoint && content) {
          appendValue(values, ownPoint.key, content);
          noteMatched(block.heading, ownPoint);
        } else if (content) {
          // A heading that only names a bab (section) with no text of its
          // own is structural, not lost content.
          if (!(block.heading && sectionNorms.has(headingNorm))) {
            unmatched.push({
              heading: block.heading || "Bagian awal dokumen",
              text: content.slice(0, MAX_POINT_VALUE),
            });
          }
        }
      }

      // Client name fallback: a filled point that is the name field.
      if (!clientName) {
        for (const point of points) {
          if (
            point.norm === "nama" ||
            point.norm === "nama lengkap" ||
            point.norm === "nama klien" ||
            point.norm.startsWith("nama ")
          ) {
            const v = (values[point.key] ?? "").split("\n")[0]?.trim() ?? "";
            if (v) {
              clientName = v;
              break;
            }
          }
        }
      }
      clientName = clientName.slice(0, 200);

      const result = await db
        .insert(schema.drafts)
        .values({
          formatId: args.formatId,
          clientName,
          values: JSON.stringify(values),
        })
        .returning({ id: schema.drafts.id });
      const inserted = result[0];
      if (!inserted) throw new Error("Draf hasil impor gagal dibuat.");
      ctx.invalidateQueries();
      return {
        draft_id: inserted.id,
        client_name: clientName,
        filled: countFilled(structure, values),
        total: countPoints(structure),
        matched,
        unmatched,
      };
    },
  }),

  placeImportBlock: defineAction({
    description:
      "Appends an unmatched imported text block into one point of an existing draft (manual placement after a Word import).",
    request: z.object({
      draftId: z.number().int().positive(),
      pointKey: z.string().min(1).max(100),
      text: z.string().trim().min(1, "Isi bagian wajib ada.").max(40000),
    }),
    response: z.object({
      ok: z.literal(true),
      filled: z.number(),
      total: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const draftRows = await db
        .select()
        .from(schema.drafts)
        .where(eq(schema.drafts.id, args.draftId))
        .limit(1);
      const draft = draftRows[0];
      if (!draft) throw new Error("Litmas tidak ditemukan.");
      const formatRows = await db
        .select()
        .from(schema.formats)
        .where(eq(schema.formats.id, draft.formatId))
        .limit(1);
      const format = formatRows[0];
      if (!format) throw new Error("Format untuk Litmas ini sudah terhapus.");
      const structure = parseStructure(format.structure);
      const exists = structure.some((s) =>
        s.points.some((p) => p.key === args.pointKey),
      );
      if (!exists) throw new Error("Poin tujuan tidak ada di format ini.");
      const values = parseValues(draft.values);
      appendValue(values, args.pointKey, args.text);
      await db
        .update(schema.drafts)
        .set({ values: JSON.stringify(values), updatedAt: new Date() })
        .where(eq(schema.drafts.id, args.draftId));
      ctx.invalidateQueries();
      return {
        ok: true as const,
        filled: countFilled(structure, values),
        total: countPoints(structure),
      };
    },
  }),

  splitFormatPoints: defineAction({
    description:
      "One-time split (guru, 2026-12-01): in every format, Riwayat Pendidikan Klien becomes Pendidikan Dalam Keluarga/Formal/NonFormal, Riwayat Tingkah Laku Klien becomes per-aspect points, Kondisi Ekonomi, Budaya, Pendidikan, dan Lingkungan becomes four points, and Akibat Tindak Pidana becomes one point per affected party. Draft text typed under a combined point is redistributed into the new points by its own segment headings; nothing is reworded or dropped. Idempotent: formats already split are left untouched.",
    request: z.object({}),
    response: z.object({
      ok: z.literal(true),
      formats_changed: z.number(),
      points_before: z.number(),
      points_after: z.number(),
      drafts_migrated: z.number(),
      details: z.array(
        z.object({
          format_id: z.number(),
          format_name: z.string(),
          before: z.number(),
          after: z.number(),
          splits: z.array(z.string()),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const formatRows = await db
        .select()
        .from(schema.formats)
        .orderBy(asc(schema.formats.id));
      const details: {
        format_id: number;
        format_name: string;
        before: number;
        after: number;
        splits: string[];
      }[] = [];
      let pointsBefore = 0;
      let pointsAfter = 0;
      let draftsMigrated = 0;

      for (const row of formatRows) {
        const structure = parseStructure(row.structure);
        const before = countPoints(structure);
        pointsBefore += before;
        const planned = planFormatSplits(
          { id: row.id, name: row.name },
          structure,
        );
        if (planned.plans.length === 0) {
          pointsAfter += before;
          continue;
        }
        const after = countPoints(planned.structure);
        pointsAfter += after;
        await db
          .update(schema.formats)
          .set({
            structure: JSON.stringify(planned.structure),
            updatedAt: new Date(),
          })
          .where(eq(schema.formats.id, row.id));

        // Redistribute any draft text typed under the combined points.
        const labelByKey = new Map<string, string>();
        for (const section of structure) {
          for (const point of section.points) labelByKey.set(point.key, point.label);
        }
        const draftRows = await db
          .select()
          .from(schema.drafts)
          .where(eq(schema.drafts.formatId, row.id));
        for (const draft of draftRows) {
          const values = parseValues(draft.values);
          let changed = false;
          for (const plan of planned.plans) {
            const raw = (values[plan.oldKey] ?? "").trim();
            if (!raw) continue;
            const routed = redistributeValue(plan, raw);
            delete values[plan.oldKey];
            for (const [key, text] of Object.entries(routed)) {
              const existing = (values[key] ?? "").trim();
              values[key] = existing ? `${existing}\n\n${text}` : text;
            }
            changed = true;
          }
          if (changed) {
            await db
              .update(schema.drafts)
              .set({ values: JSON.stringify(values) })
              .where(eq(schema.drafts.id, draft.id));
            draftsMigrated += 1;
          }
        }

        details.push({
          format_id: row.id,
          format_name: row.name,
          before,
          after,
          splits: planned.plans.map(
            (plan) =>
              `${labelByKey.get(plan.oldKey) ?? plan.oldKey} → ${plan.parts
                .map((p) => p.label)
                .join(" · ")}`,
          ),
        });
      }

      if (details.length > 0) ctx.invalidateQueries();
      return {
        ok: true as const,
        formats_changed: details.length,
        points_before: pointsBefore,
        points_after: pointsAfter,
        drafts_migrated: draftsMigrated,
        details,
      };
    },
  }),

  deleteDraft: defineAction({
    description: "Deletes one Litmas draft.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.drafts).where(eq(schema.drafts.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),
} satisfies ActionsModule;

// Referenced by the client's structure types.
export type { Point, Section };
