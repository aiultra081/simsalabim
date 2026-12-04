import { useEffect, useRef, useState, type ChangeEvent, type CSSProperties } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  SafeAreaTopScrim,
  bytesToBase64,
  setFailureNoticeText,
} from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import { api, type ApiResponse } from "./api";
import type { Actions, Section, Point } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();

setFailureNoticeText((_error, message) => `Terjadi kendala: ${message} Silakan coba lagi.`);

type FormatSummary = ApiResponse<typeof api, "listFormats">["formats"][number];
type DraftSummary = ApiResponse<typeof api, "listDrafts">["drafts"][number];
type DraftStatus = DraftSummary["status"];
type BackgroundData = ApiResponse<typeof api, "getBackground">;
type BackgroundMode = BackgroundData["mode"];

type View =
  | { name: "home" }
  | { name: "formatNew" }
  | { name: "formatEdit"; id: number }
  | { name: "draft"; id: number }
  | { name: "import"; formatId: number }
  | { name: "settings" };

const dateFmt = new Intl.DateTimeFormat("id-ID", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

let keyCounter = 0;
function newKey(prefix: string): string {
  keyCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${keyCounter}`;
}

const inputCls =
  "w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-base text-[var(--text)] placeholder:text-[var(--dim)] focus:border-[var(--accent)] focus:outline-none";
const primaryBtn =
  "rounded-lg bg-[var(--accent)] px-4 py-2 font-medium text-[var(--bg)] disabled:opacity-50";
const ghostBtn =
  "rounded-lg border border-[var(--border)] px-4 py-2 font-medium text-[var(--text)] disabled:opacity-50";
const smallGhostBtn =
  "rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-medium text-[var(--text)] disabled:opacity-50";

function StatusChip({
  status,
  processing = false,
}: {
  status: DraftStatus;
  processing?: boolean;
}) {
  if (status === "siap") {
    return (
      <span className="rounded-full bg-[var(--gold-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--gold)]">
        {processing ? "Sedang diproses…" : "Terkirim · menunggu diproses"}
      </span>
    );
  }
  if (status === "selesai") {
    return (
      <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--accent)]">
        Sudah di Drive
      </span>
    );
  }
  return (
    <span className="rounded-full bg-[var(--surface-alt)] px-2.5 py-0.5 text-xs font-semibold text-[var(--dim)]">
      Sedang diisi
    </span>
  );
}

// A "Proses sekarang" request counts as still running for 30 minutes
// (mirrors the server-side guard in requestProcessing); after that the
// button can be pressed again, e.g. if a run stalled.
function processFresh(requestedAt: string | null): boolean {
  if (!requestedAt) return false;
  return Date.now() - new Date(requestedAt).getTime() < 30 * 60 * 1000;
}

// The agreed flow, shown as a trail so guru always sees where a Litmas is:
// 1 pilih format -> 2 ketik inti -> 3 kirim -> 4 hasil di Drive.
const FLOW_STEPS = ["Pilih format", "Ketik inti kalimat", "Kirim", "Hasil di Drive"] as const;

function FlowSteps({ active }: { active: 0 | 1 | 2 | 3 }) {
  return (
    <ol className="flex flex-wrap items-center gap-x-2 gap-y-1" aria-label="Alur Litmas">
      {FLOW_STEPS.map((label, i) => (
        <li key={label} className="flex items-center gap-2">
          {i > 0 ? (
            <span aria-hidden="true" className="text-[var(--dim)]">
              →
            </span>
          ) : null}
          <span
            aria-current={i === active ? "step" : undefined}
            className={
              i === active
                ? "rounded-full bg-[var(--accent)] px-2.5 py-0.5 text-xs font-semibold text-[var(--bg)]"
                : i < active
                  ? "rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--accent)]"
                  : "rounded-full bg-[var(--surface-alt)] px-2.5 py-0.5 text-xs font-semibold text-[var(--dim)]"
            }
          >
            {i + 1}. {label}
          </span>
        </li>
      ))}
    </ol>
  );
}

function ProgressBar({ filled, total }: { filled: number; total: number }) {
  const pct = total > 0 ? Math.round((filled / total) * 100) : 0;
  return (
    <div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-alt)]">
        <div
          className="h-full rounded-full bg-[var(--gold)] transition-all"
          style={{ width: `${pct}%` }}
        />
      </div>
      <p className="mt-1 text-xs text-[var(--dim)]">
        {filled} dari {total} poin terisi
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Home: format database picker + drafts in progress
// ---------------------------------------------------------------------------

function Home({ navigate }: { navigate: (v: View) => void }) {
  const queryClient = useQueryClient();
  const formats = useQuery({ queryKey: ["formats"], queryFn: () => api.listFormats({}) });
  const drafts = useQuery({
    queryKey: ["drafts"],
    queryFn: () => api.listDrafts({}),
    // While any Litmas waits to be processed, poll gently so its card
    // flips to "Sudah di Drive" on its own when processing finishes.
    refetchInterval: (q) =>
      q.state.data?.drafts.some((d) => d.status === "siap") ? 20000 : false,
  });

  const startDraft = useMutation({
    mutationFn: async (formatId: number) => await api.createDraft({ formatId }),
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: ["drafts"] });
      navigate({ name: "draft", id: data.id });
    },
  });

  const [selectedFormatId, setSelectedFormatId] = useState<number | null>(null);
  const [confirmDeleteDraftId, setConfirmDeleteDraftId] = useState<number | null>(null);

  // Edit on a sent/finished draft reopens it for typing: back to "isian"
  // so the changes can be sent again with Kirim.
  const reopenDraft = useMutation({
    mutationFn: async (draft: DraftSummary) => {
      if (draft.status !== "isian") {
        await api.setDraftStatus({ id: draft.id, status: "isian" });
      }
    },
    onSuccess: (_data, draft) => {
      void queryClient.invalidateQueries({ queryKey: ["drafts"] });
      navigate({ name: "draft", id: draft.id });
    },
  });

  const deleteDraft = useMutation({
    mutationFn: async (id: number) => await api.deleteDraft({ id }),
    onSuccess: () => {
      setConfirmDeleteDraftId(null);
      void queryClient.invalidateQueries({ queryKey: ["drafts"] });
    },
  });

  // Kirim ulang straight from the list: a finished (or already sent)
  // Litmas goes back to "siap" so the processor rebuilds the same Drive
  // file from the latest typing — no need to open the draft first.
  const resubmitDraft = useMutation({
    mutationFn: async (id: number) => await api.submitDraft({ id }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["drafts"] });
    },
  });

  // Proses sekarang straight from the list: the assistant starts
  // paraphrasing this submitted Litmas right away instead of guru
  // waiting for a periodic check.
  const processDraft = useMutation({
    mutationFn: async (id: number) => await api.requestProcessing({ id }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["drafts"] });
    },
  });

  const formatList = formats.data?.formats ?? [];
  const selectedFormat =
    formatList.find((f) => f.id === selectedFormatId) ?? formatList[0] ?? null;

  return (
    <main className="mx-auto w-full max-w-3xl px-4 pb-10">
      <section className="pt-6">
        <h1 className="font-doc text-3xl font-semibold text-[var(--text)]">
          Pilih format Litmas
        </h1>
        <p className="mt-2 text-base text-[var(--dim)]">
          Format diambil dari database format yang guru susun sendiri. Setelah format
          dipilih, kolom isian per poin mengikuti struktur format itu.
        </p>
        <div className="mt-4">
          <FlowSteps active={0} />
        </div>
      </section>

      <section className="mt-6" aria-label="Daftar format">
        {formats.isPending ? (
          <p className="text-sm text-[var(--dim)]">Memuat format…</p>
        ) : formats.error ? (
          <p className="text-sm text-red-700 dark:text-red-400">
            Daftar format gagal dimuat. Tarik untuk mencoba lagi.
          </p>
        ) : formats.data.formats.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-8 text-center">
            <p className="font-doc text-xl font-medium text-[var(--text)]">
              Belum ada format di database
            </p>
            <p className="mx-auto mt-2 max-w-md text-sm text-[var(--dim)]">
              Buat format pertama guru — beri nama, susun bab-babnya, dan tentukan
              poin-poin di tiap bab. Format itu langsung muncul di sini dan menjadi
              kerangka isian Litmas.
            </p>
            <button
              type="button"
              className={`${primaryBtn} mt-5`}
              onClick={() => navigate({ name: "formatNew" })}
            >
              Buat format pertama
            </button>
          </div>
        ) : (
          <>
            <div>
              <label
                htmlFor="format-picker"
                className="text-sm font-medium text-[var(--text)]"
              >
                Format Litmas
              </label>
              <select
                id="format-picker"
                className={`${inputCls} mt-1`}
                value={selectedFormat?.id ?? ""}
                onChange={(e) => setSelectedFormatId(Number(e.target.value))}
              >
                {formatList.map((format: FormatSummary) => (
                  <option key={format.id} value={format.id}>
                    {format.name}
                  </option>
                ))}
              </select>
            </div>
            {selectedFormat ? (
              <div className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-5 py-4">
                {selectedFormat.description ? (
                  <p className="text-sm text-[var(--dim)]">
                    {selectedFormat.description}
                  </p>
                ) : null}
                <p
                  className={`text-sm text-[var(--dim)] ${selectedFormat.description ? "mt-2" : ""}`}
                >
                  {selectedFormat.sections} bab · {selectedFormat.points} poin
                </p>
                <div className="mt-4 flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={primaryBtn}
                    disabled={startDraft.isPending}
                    onClick={() => startDraft.mutate(selectedFormat.id)}
                  >
                    Mulai Litmas baru
                  </button>
                  <button
                    type="button"
                    className={ghostBtn}
                    onClick={() =>
                      navigate({ name: "import", formatId: selectedFormat.id })
                    }
                  >
                    Impor Word / PDF
                  </button>
                  <button
                    type="button"
                    className={ghostBtn}
                    onClick={() =>
                      navigate({ name: "formatEdit", id: selectedFormat.id })
                    }
                  >
                    Ubah format
                  </button>
                </div>
              </div>
            ) : null}
            <button
              type="button"
              className={`${ghostBtn} mt-4 w-full`}
              onClick={() => navigate({ name: "formatNew" })}
            >
              + Tambah format baru
            </button>
          </>
        )}
      </section>

      <section className="mt-10" aria-label="Litmas yang sedang dikerjakan">
        <h2 className="font-doc text-2xl font-semibold text-[var(--text)]">
          Litmas yang sedang dikerjakan
        </h2>
        {drafts.isPending ? (
          <p className="mt-3 text-sm text-[var(--dim)]">Memuat…</p>
        ) : drafts.error ? (
          <p className="mt-3 text-sm text-red-700 dark:text-red-400">
            Daftar Litmas gagal dimuat.
          </p>
        ) : drafts.data.drafts.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--dim)]">
            Belum ada Litmas yang dikerjakan. Pilih format di atas untuk memulai.
          </p>
        ) : (
          <ul className="mt-4 space-y-3">
            {drafts.data.drafts.map((draft: DraftSummary) => (
              <li
                key={draft.id}
                className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-5 py-4"
              >
                <button
                  type="button"
                  className="w-full text-left"
                  onClick={() => navigate({ name: "draft", id: draft.id })}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-doc text-xl font-semibold text-[var(--text)]">
                      {draft.client_name.trim()
                        ? draft.client_name
                        : "(nama klien belum diisi)"}
                    </span>
                    <StatusChip
                      status={draft.status}
                      processing={processFresh(draft.process_requested_at)}
                    />
                  </div>
                  <p className="mt-1 text-sm text-[var(--dim)]">
                    {draft.format_name} · terakhir diubah{" "}
                    {dateFmt.format(new Date(draft.updated_at))}
                    {draft.submitted_at
                      ? ` · terkirim ${dateFmt.format(new Date(draft.submitted_at))}`
                      : ""}
                  </p>
                  <div className="mt-3">
                    <ProgressBar filled={draft.filled} total={draft.total} />
                  </div>
                  {draft.status === "siap" ? (
                    <p className="mt-2 text-left text-xs text-[var(--dim)]">
                      {processFresh(draft.process_requested_at)
                        ? "Sedang diproses sekarang — parafrase sedang dikerjakan. Status berubah sendiri menjadi “Sudah di Drive” setelah selesai; aplikasi boleh ditutup."
                        : "Sudah terkirim, menunggu diproses. Tekan “Proses sekarang” di bawah untuk memprosesnya sekarang juga."}
                    </p>
                  ) : null}
                </button>
                {confirmDeleteDraftId === draft.id ? (
                  <div className="mt-3 border-t border-[var(--border)] pt-3">
                    <p className="text-sm text-[var(--text)]">
                      Litmas untuk {draft.client_name.trim() || "klien ini"} akan
                      terhapus beserta semua isiannya. Yakin?
                    </p>
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        className="rounded-lg bg-red-700 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
                        disabled={deleteDraft.isPending}
                        onClick={() => deleteDraft.mutate(draft.id)}
                      >
                        Ya, hapus
                      </button>
                      <button
                        type="button"
                        className={smallGhostBtn}
                        onClick={() => setConfirmDeleteDraftId(null)}
                      >
                        Batal
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      className={smallGhostBtn}
                      disabled={reopenDraft.isPending}
                      onClick={() => reopenDraft.mutate(draft)}
                    >
                      Edit
                    </button>
                    {draft.status === "siap" ? (
                      <button
                        type="button"
                        className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-medium text-[var(--bg)] disabled:opacity-50"
                        disabled={
                          processFresh(draft.process_requested_at) ||
                          (processDraft.isPending &&
                            processDraft.variables === draft.id)
                        }
                        onClick={() => processDraft.mutate(draft.id)}
                      >
                        {processDraft.isPending &&
                        processDraft.variables === draft.id
                          ? "Meminta proses…"
                          : processFresh(draft.process_requested_at)
                            ? "Sedang diproses…"
                            : "Proses sekarang"}
                      </button>
                    ) : null}
                    {draft.status !== "isian" ? (
                      <button
                        type="button"
                        className={
                          draft.status === "siap"
                            ? smallGhostBtn
                            : "rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-medium text-[var(--bg)] disabled:opacity-50"
                        }
                        disabled={
                          resubmitDraft.isPending &&
                          resubmitDraft.variables === draft.id
                        }
                        onClick={() => resubmitDraft.mutate(draft.id)}
                      >
                        {resubmitDraft.isPending &&
                        resubmitDraft.variables === draft.id
                          ? "Mengirim…"
                          : "Kirim ulang"}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-medium text-red-700 disabled:opacity-50 dark:text-red-400"
                      onClick={() => setConfirmDeleteDraftId(draft.id)}
                    >
                      Delete
                    </button>
                  </div>
                  {resubmitDraft.isError &&
                  resubmitDraft.variables === draft.id ? (
                    <p className="mt-2 text-sm font-medium text-red-700 dark:text-red-400">
                      {resubmitDraft.error instanceof Error
                        ? resubmitDraft.error.message
                        : "Kirim ulang gagal. Coba lagi."}
                    </p>
                  ) : null}
                  {processDraft.isError &&
                  processDraft.variables === draft.id ? (
                    <p className="mt-2 text-sm font-medium text-red-700 dark:text-red-400">
                      {processDraft.error instanceof Error
                        ? processDraft.error.message
                        : "Permintaan proses gagal. Coba lagi."}
                    </p>
                  ) : null}
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

// ---------------------------------------------------------------------------
// Format builder: name + sections (bab) + points, stored in the database
// ---------------------------------------------------------------------------

function FormatEditor({
  formatId,
  onDone,
  onCancel,
}: {
  formatId?: number;
  onDone: () => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const existing = useQuery({
    queryKey: ["format", formatId],
    queryFn: () => api.getFormat({ id: formatId ?? 0 }),
    enabled: formatId != null,
  });

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [sections, setSections] = useState<Section[]>([
    {
      key: newKey("bab"),
      title: "",
      note: "",
      points: [{ key: newKey("poin"), label: "", kind: "poin", hint: "" }],
    },
  ]);
  const [loaded, setLoaded] = useState(formatId == null);
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (formatId != null && existing.data && !loaded) {
      const f = existing.data.format;
      setName(f.name);
      setDescription(f.description);
      setSections(f.structure);
      setLoaded(true);
    }
  }, [existing.data, formatId, loaded]);

  const save = useMutation({
    mutationFn: async () =>
      formatId != null
        ? await api.updateFormat({ id: formatId, name, description, structure: sections })
        : await api.createFormat({ name, description, structure: sections }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["formats"] });
      void queryClient.invalidateQueries({ queryKey: ["drafts"] });
      onDone();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Format gagal disimpan."),
  });

  const remove = useMutation({
    mutationFn: async () => await api.deleteFormat({ id: formatId ?? 0 }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["formats"] });
      void queryClient.invalidateQueries({ queryKey: ["drafts"] });
      onDone();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Format gagal dihapus."),
  });

  function patchSection(idx: number, patch: Partial<Section>) {
    setSections((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  }
  function patchPoint(sIdx: number, pIdx: number, patch: Partial<Point>) {
    setSections((prev) =>
      prev.map((s, i) =>
        i === sIdx
          ? { ...s, points: s.points.map((p, j) => (j === pIdx ? { ...p, ...patch } : p)) }
          : s,
      ),
    );
  }
  function moveSection(idx: number, dir: -1 | 1) {
    setSections((prev) => {
      const next = [...prev];
      const target = idx + dir;
      const item = next[idx];
      const swap = next[target];
      if (!item || !swap) return prev;
      next[idx] = swap;
      next[target] = item;
      return next;
    });
  }
  function movePoint(sIdx: number, pIdx: number, dir: -1 | 1) {
    setSections((prev) =>
      prev.map((s, i) => {
        if (i !== sIdx) return s;
        const points = [...s.points];
        const target = pIdx + dir;
        const item = points[pIdx];
        const swap = points[target];
        if (!item || !swap) return s;
        points[pIdx] = swap;
        points[target] = item;
        return { ...s, points };
      }),
    );
  }

  function handleSave() {
    if (!name.trim()) {
      setError("Nama format wajib diisi.");
      return;
    }
    for (const s of sections) {
      if (!s.title.trim()) {
        setError("Setiap bab wajib punya judul.");
        return;
      }
      for (const p of s.points) {
        if (!p.label.trim()) {
          setError(`Ada poin tanpa label di bab "${s.title}".`);
          return;
        }
      }
    }
    if (sections.reduce((n, s) => n + s.points.length, 0) === 0) {
      setError("Format harus punya minimal satu poin.");
      return;
    }
    setError("");
    save.mutate();
  }

  if (formatId != null && !loaded) {
    return (
      <main className="mx-auto w-full max-w-3xl px-4 py-10">
        <p className="text-sm text-[var(--dim)]">
          {existing.error ? "Format gagal dimuat." : "Memuat format…"}
        </p>
        <button type="button" className={`${ghostBtn} mt-4`} onClick={onCancel}>
          Kembali
        </button>
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-3xl px-4 pb-10">
      <div className="pt-6">
        <button type="button" className={smallGhostBtn} onClick={onCancel}>
          ← Kembali
        </button>
        <h1 className="font-doc mt-4 text-3xl font-semibold text-[var(--text)]">
          {formatId != null ? "Ubah format" : "Format baru"}
        </h1>
        <p className="mt-2 text-base text-[var(--dim)]">
          Susun bab dan poinnya sekali di sini. Setelah disimpan, format ini muncul di
          daftar format dan kolom isian Litmas mengikuti susunannya.
        </p>
      </div>

      <div className="mt-6 space-y-4">
        <div>
          <label htmlFor="format-name" className="text-sm font-medium text-[var(--text)]">
            Nama format
          </label>
          <input
            id="format-name"
            {...FIELDS.createFormat.name}
            className={`${inputCls} mt-1`}
            placeholder="mis. Litmas PB"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div>
          <label
            htmlFor="format-description"
            className="text-sm font-medium text-[var(--text)]"
          >
            Keterangan <span className="font-normal text-[var(--dim)]">(boleh kosong)</span>
          </label>
          <input
            id="format-description"
            {...FIELDS.createFormat.description}
            className={`${inputCls} mt-1`}
            placeholder="mis. Untuk pengusulan Pembebasan Bersyarat"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
      </div>

      <div className="mt-8 space-y-5">
        {sections.map((section, sIdx) => (
          <section
            key={section.key}
            className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-4"
            aria-label={`Bab ${sIdx + 1}`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold tracking-wide text-[var(--gold)] uppercase">
                Bab {sIdx + 1}
              </span>
              <div className="flex gap-1">
                <button
                  type="button"
                  aria-label={`Naikkan bab ${sIdx + 1}`}
                  className={smallGhostBtn}
                  disabled={sIdx === 0}
                  onClick={() => moveSection(sIdx, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={`Turunkan bab ${sIdx + 1}`}
                  className={smallGhostBtn}
                  disabled={sIdx === sections.length - 1}
                  onClick={() => moveSection(sIdx, 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  aria-label={`Hapus bab ${sIdx + 1}`}
                  className={smallGhostBtn}
                  disabled={sections.length === 1}
                  onClick={() =>
                    setSections((prev) => prev.filter((_, i) => i !== sIdx))
                  }
                >
                  Hapus bab
                </button>
              </div>
            </div>
            <label className="mt-3 block text-sm font-medium text-[var(--text)]">
              Judul bab
              <input
                aria-label={`Judul bab ${sIdx + 1}`}
                className={`${inputCls} mt-1`}
                placeholder="mis. Riwayat Hidup dan Perkembangan Klien"
                maxLength={200}
                value={section.title}
                onChange={(e) => patchSection(sIdx, { title: e.target.value })}
              />
            </label>
            <label className="mt-3 block text-sm font-medium text-[var(--text)]">
              Catatan bab <span className="font-normal text-[var(--dim)]">(boleh kosong)</span>
              <input
                aria-label={`Catatan bab ${sIdx + 1}`}
                className={`${inputCls} mt-1`}
                placeholder="mis. Bagian ini teks baku, tidak perlu diketik"
                maxLength={500}
                value={section.note}
                onChange={(e) => patchSection(sIdx, { note: e.target.value })}
              />
            </label>

            <div className="mt-4 space-y-3">
              {section.points.map((point, pIdx) => (
                <div
                  key={point.key}
                  className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--dim)]">
                      Poin {pIdx + 1}
                    </span>
                    <div className="flex gap-1">
                      <button
                        type="button"
                        aria-label={`Naikkan poin ${pIdx + 1} bab ${sIdx + 1}`}
                        className={smallGhostBtn}
                        disabled={pIdx === 0}
                        onClick={() => movePoint(sIdx, pIdx, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        aria-label={`Turunkan poin ${pIdx + 1} bab ${sIdx + 1}`}
                        className={smallGhostBtn}
                        disabled={pIdx === section.points.length - 1}
                        onClick={() => movePoint(sIdx, pIdx, 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        aria-label={`Hapus poin ${pIdx + 1} bab ${sIdx + 1}`}
                        className={smallGhostBtn}
                        onClick={() =>
                          patchSection(sIdx, {
                            points: section.points.filter((_, j) => j !== pIdx),
                          })
                        }
                      >
                        Hapus
                      </button>
                    </div>
                  </div>
                  <label className="mt-2 block text-sm font-medium text-[var(--text)]">
                    Label poin
                    <input
                      aria-label={`Label poin ${pIdx + 1} bab ${sIdx + 1}`}
                      className={`${inputCls} mt-1`}
                      placeholder="mis. Riwayat Kelahiran"
                      maxLength={200}
                      value={point.label}
                      onChange={(e) => patchPoint(sIdx, pIdx, { label: e.target.value })}
                    />
                  </label>
                  <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <label className="block text-sm font-medium text-[var(--text)]">
                      Jenis isian
                      <select
                        aria-label={`Jenis isian poin ${pIdx + 1} bab ${sIdx + 1}`}
                        className={`${inputCls} mt-1`}
                        value={point.kind}
                        onChange={(e) =>
                          patchPoint(sIdx, pIdx, {
                            kind: e.target.value === "singkat" ? "singkat" : "poin",
                          })
                        }
                      >
                        <option value="poin">Poin narasi (kolom panjang)</option>
                        <option value="singkat">Isian singkat (satu baris)</option>
                      </select>
                    </label>
                    <label className="block text-sm font-medium text-[var(--text)]">
                      Petunjuk <span className="font-normal text-[var(--dim)]">(boleh kosong)</span>
                      <input
                        aria-label={`Petunjuk poin ${pIdx + 1} bab ${sIdx + 1}`}
                        className={`${inputCls} mt-1`}
                        placeholder="mis. Tulis poin mentahnya saja"
                        maxLength={300}
                        value={point.hint}
                        onChange={(e) => patchPoint(sIdx, pIdx, { hint: e.target.value })}
                      />
                    </label>
                  </div>
                </div>
              ))}
              <button
                type="button"
                className={`${smallGhostBtn} w-full`}
                onClick={() =>
                  patchSection(sIdx, {
                    points: [
                      ...section.points,
                      { key: newKey("poin"), label: "", kind: "poin", hint: "" },
                    ],
                  })
                }
              >
                + Tambah poin di bab ini
              </button>
            </div>
          </section>
        ))}
        <button
          type="button"
          className={`${ghostBtn} w-full`}
          onClick={() =>
            setSections((prev) => [
              ...prev,
              {
                key: newKey("bab"),
                title: "",
                note: "",
                points: [{ key: newKey("poin"), label: "", kind: "poin", hint: "" }],
              },
            ])
          }
        >
          + Tambah bab
        </button>
      </div>

      {error ? (
        <p className="mt-5 text-sm font-medium text-red-700 dark:text-red-400">{error}</p>
      ) : null}

      <div className="mt-6 flex flex-wrap gap-2">
        <button
          type="button"
          className={primaryBtn}
          disabled={save.isPending}
          onClick={handleSave}
        >
          {save.isPending ? "Menyimpan…" : "Simpan format"}
        </button>
        <button type="button" className={ghostBtn} onClick={onCancel}>
          Batal
        </button>
      </div>

      {formatId != null ? (
        <div className="mt-10 border-t border-[var(--border)] pt-5">
          {confirmDelete ? (
            <div>
              <p className="text-sm text-[var(--text)]">
                Format ini dan semua Litmas yang memakai format ini akan terhapus. Yakin?
              </p>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  className="rounded-lg bg-red-700 px-4 py-2 font-medium text-white disabled:opacity-50"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate()}
                >
                  Ya, hapus format
                </button>
                <button
                  type="button"
                  className={ghostBtn}
                  onClick={() => setConfirmDelete(false)}
                >
                  Batal
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="text-sm font-medium text-red-700 dark:text-red-400"
              onClick={() => setConfirmDelete(true)}
            >
              Hapus format ini
            </button>
          )}
        </div>
      ) : null}
    </main>
  );
}

// ---------------------------------------------------------------------------
// Display-only sub-fields for Bab III Identitas Orang Tua in "Litmas PB -
// Format Integrasi" (guru, 2026-12-01): Ayah Kandung and Ibu render as
// sub-fields in the form, stored under "<pointKey>.<subKey>". The stored
// format keeps ONE point per parent and stays locked — at Kirim the
// server joins the sub-fields back into that point's text, and progress
// counts per point, never per sub-field.
// ---------------------------------------------------------------------------

type SubField = { key: string; label: string };

const PARENT_SUBFIELDS: Record<string, SubField[]> = {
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

function parentSubFields(
  formatName: string,
  section: Section,
  point: Point,
): SubField[] | null {
  if (formatName !== "Litmas PB - Format Integrasi") return null;
  if (section.key !== "identitas-ortu") return null;
  return PARENT_SUBFIELDS[point.key] ?? null;
}

function isPointFilled(
  values: Record<string, string>,
  point: Point,
  subs: SubField[] | null,
): boolean {
  if ((values[point.key] ?? "").trim().length > 0) return true;
  if (!subs) return false;
  return subs.some(
    (s) => (values[`${point.key}.${s.key}`] ?? "").trim().length > 0,
  );
}

// A draft whose parent point already holds joined or imported text (but
// no sub-values yet) is still shown split: "Label: value" lines are
// parsed back into their sub-fields, and any other line joins the field
// above it (or the first field), so typed text is never hidden.
function expandParentValues(
  format: { name: string; structure: Section[] },
  values: Record<string, string>,
): Record<string, string> {
  const out = { ...values };
  for (const section of format.structure) {
    for (const point of section.points) {
      const subs = parentSubFields(format.name, section, point);
      if (!subs) continue;
      const hasSub = subs.some(
        (s) => (out[`${point.key}.${s.key}`] ?? "").trim().length > 0,
      );
      const parent = (out[point.key] ?? "").trim();
      if (hasSub || !parent) continue;
      let current: SubField | null = null;
      for (const rawLine of parent.split("\n")) {
        const line = rawLine.trim();
        if (!line) continue;
        const matched = subs.find((s) =>
          line.toLowerCase().startsWith(`${s.label.toLowerCase()}:`),
        );
        if (matched) {
          current = matched;
          const rest = line.slice(matched.label.length + 1).trim();
          if (rest) {
            const k = `${point.key}.${matched.key}`;
            out[k] = out[k] ? `${out[k]} ${rest}` : rest;
          }
        } else {
          const target = current ?? subs[0];
          if (!target) continue;
          const k = `${point.key}.${target.key}`;
          out[k] = out[k] ? `${out[k]} ${line}` : line;
        }
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Draft editor: per-point form rendered from the chosen format's structure
// ---------------------------------------------------------------------------

function DraftEditor({ draftId, onBack }: { draftId: number; onBack: () => void }) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["draft", draftId],
    queryFn: () => api.getDraft({ id: draftId }),
    // While a Litmas waits to be paraphrased, poll gently so the panel
    // flips to "Sudah di Drive" on its own when processing finishes —
    // guru does not have to keep reopening the draft to check.
    refetchInterval: (q) =>
      q.state.data?.draft.status === "siap" ? 20000 : false,
  });

  const [clientName, setClientName] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<DraftStatus>("isian");
  const [driveUrl, setDriveUrl] = useState<string | null>(null);
  const [driveFolderUrl, setDriveFolderUrl] = useState<string | null>(null);
  const [submittedAt, setSubmittedAt] = useState<string | null>(null);
  const [processRequestedAt, setProcessRequestedAt] = useState<string | null>(null);
  const [changedAfterSubmit, setChangedAfterSubmit] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "menyimpan" | "tersimpan" | "gagal">(
    "idle",
  );
  const [statusError, setStatusError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const initializedRef = useRef(false);
  const dirtyRef = useRef(false);

  useEffect(() => {
    if (query.data && !initializedRef.current) {
      initializedRef.current = true;
      setClientName(query.data.draft.client_name);
      setValues(expandParentValues(query.data.format, query.data.draft.values));
      setStatus(query.data.draft.status);
      setDriveUrl(query.data.draft.drive_url);
      setDriveFolderUrl(query.data.draft.drive_folder_url);
      setSubmittedAt(query.data.draft.submitted_at);
      setProcessRequestedAt(query.data.draft.process_requested_at);
    }
  }, [query.data]);

  // Follow background progress while waiting: when the processor marks
  // this draft selesai (seen via the polling above), flip the local
  // status and Drive links without touching what guru has typed.
  useEffect(() => {
    if (!query.data || !initializedRef.current) return;
    const server = query.data.draft;
    setProcessRequestedAt(server.process_requested_at);
    if (server.status !== status) {
      setStatus(server.status);
      setDriveUrl(server.drive_url);
      setDriveFolderUrl(server.drive_folder_url);
      setSubmittedAt(server.submitted_at);
      if (server.status === "selesai") setChangedAfterSubmit(false);
    }
  }, [query.data, status]);

  const save = useMutation({
    mutationFn: async (payload: { clientName: string; values: Record<string, string> }) =>
      await api.saveDraft({ id: draftId, ...payload }),
    onSuccess: () => {
      setSaveState("tersimpan");
      void queryClient.invalidateQueries({ queryKey: ["drafts"] });
    },
    onError: () => setSaveState("gagal"),
  });
  const saveRef = useRef(save);
  saveRef.current = save;

  useEffect(() => {
    if (!initializedRef.current || !dirtyRef.current) return;
    setSaveState("menyimpan");
    const timer = setTimeout(() => {
      saveRef.current.mutate({ clientName, values });
    }, 900);
    return () => clearTimeout(timer);
  }, [clientName, values, draftId]);

  // The Kirim step: flush the latest typing first so what gets sent is
  // exactly what is on screen, then record the submission server-side.
  const submit = useMutation({
    mutationFn: async () => {
      await saveRef.current.mutateAsync({ clientName, values });
      return await api.submitDraft({ id: draftId });
    },
    onSuccess: (data) => {
      setStatus("siap");
      setSubmittedAt(data.submitted_at);
      setProcessRequestedAt(null);
      setChangedAfterSubmit(false);
      setStatusError("");
      void queryClient.invalidateQueries({ queryKey: ["drafts"] });
    },
    onError: (e) =>
      setStatusError(e instanceof Error ? e.message : "Pengiriman gagal. Coba lagi."),
  });

  // Proses sekarang: if guru edited after the last send, flush + resend
  // first so the paraphrase uses the latest typing, then ask the
  // assistant to start processing this Litmas right away.
  const processNow = useMutation({
    mutationFn: async (): Promise<{ requested_at: string; submitted_at?: string }> => {
      if (changedAfterSubmit) {
        await saveRef.current.mutateAsync({ clientName, values });
        const sent = await api.submitDraft({ id: draftId });
        const started = await api.requestProcessing({ id: draftId });
        return { requested_at: started.requested_at, submitted_at: sent.submitted_at };
      }
      const started = await api.requestProcessing({ id: draftId });
      return { requested_at: started.requested_at };
    },
    onSuccess: (data) => {
      setStatus("siap");
      if (data.submitted_at) setSubmittedAt(data.submitted_at);
      setProcessRequestedAt(data.requested_at);
      setChangedAfterSubmit(false);
      setStatusError("");
      void queryClient.invalidateQueries({ queryKey: ["drafts"] });
      void queryClient.invalidateQueries({ queryKey: ["draft", draftId] });
    },
    onError: (e) =>
      setStatusError(
        e instanceof Error ? e.message : "Permintaan proses gagal. Coba lagi.",
      ),
  });

  const setStatusMutation = useMutation({
    mutationFn: async (next: DraftStatus) =>
      await api.setDraftStatus({ id: draftId, status: next }),
    onSuccess: (_data, next) => {
      setStatus(next);
      setStatusError("");
      if (next === "isian") {
        setSubmittedAt(null);
        setChangedAfterSubmit(false);
      }
      void queryClient.invalidateQueries({ queryKey: ["drafts"] });
    },
    onError: (e) =>
      setStatusError(e instanceof Error ? e.message : "Status gagal diubah."),
  });

  const remove = useMutation({
    mutationFn: async () => await api.deleteDraft({ id: draftId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["drafts"] });
      onBack();
    },
  });

  if (query.isPending || !query.data) {
    return (
      <main className="mx-auto w-full max-w-3xl px-4 py-10">
        <p className="text-sm text-[var(--dim)]">
          {query.error ? "Litmas gagal dimuat." : "Memuat Litmas…"}
        </p>
        <button type="button" className={`${ghostBtn} mt-4`} onClick={onBack}>
          Kembali
        </button>
      </main>
    );
  }

  const { format } = query.data;
  const total = format.structure.reduce((n, s) => n + s.points.length, 0);
  const filled = format.structure.reduce(
    (n, s) =>
      n +
      s.points.filter((p) =>
        isPointFilled(values, p, parentSubFields(format.name, s, p)),
      ).length,
    0,
  );
  const driveFileName = `${format.name} - ${clientName.trim() || "…"}.docx`;

  function markDirty() {
    dirtyRef.current = true;
    if (status === "siap") setChangedAfterSubmit(true);
  }

  function handleSubmit() {
    if (!clientName.trim()) {
      setStatusError("Isi nama klien dulu sebelum mengirim.");
      return;
    }
    if (filled === 0) {
      setStatusError("Isi minimal satu poin dulu sebelum mengirim.");
      return;
    }
    setStatusError("");
    submit.mutate();
  }

  return (
    <main className="mx-auto w-full max-w-3xl px-4 pb-10">
      <div className="pt-6">
        <button type="button" className={smallGhostBtn} onClick={onBack}>
          ← Kembali
        </button>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <h1 className="font-doc text-3xl font-semibold text-[var(--text)]">
            {format.name}
          </h1>
          <StatusChip
            status={status}
            processing={processFresh(processRequestedAt)}
          />
        </div>
        {format.description ? (
          <p className="mt-1 text-sm text-[var(--dim)]">{format.description}</p>
        ) : null}
        <div className="mt-4">
          <FlowSteps
            active={status === "isian" ? 1 : status === "siap" ? 2 : 3}
          />
        </div>
      </div>

      <div className="mt-6 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-5 py-4">
        <label htmlFor="client-name" className="text-sm font-medium text-[var(--text)]">
          Nama klien
        </label>
        <input
          id="client-name"
          {...FIELDS.saveDraft.clientName}
          className={`${inputCls} mt-1`}
          placeholder="Ketik nama klien di sini"
          value={clientName}
          onChange={(e) => {
            markDirty();
            setClientName(e.target.value);
          }}
        />
        <p className="mt-2 text-sm text-[var(--dim)]">
          Hasil parafrase masuk ke folder Drive{" "}
          <span className="font-medium text-[var(--text)]">«{format.name}»</span> dengan
          nama berkas <span className="font-medium text-[var(--text)]">{driveFileName}</span>
        </p>
        <div className="mt-4">
          <ProgressBar filled={filled} total={total} />
        </div>
        <p className="mt-2 text-xs text-[var(--dim)]" aria-live="polite">
          {saveState === "menyimpan"
            ? "Menyimpan…"
            : saveState === "tersimpan"
              ? "Semua perubahan tersimpan otomatis."
              : saveState === "gagal"
                ? "Penyimpanan terakhir gagal — ketik lagi atau periksa koneksi."
                : "Isian tersimpan otomatis."}
        </p>
      </div>

      <div className="mt-6 space-y-8">
        {format.structure.map((section, sIdx) => (
          <section key={section.key} aria-label={section.title}>
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b-2 border-[var(--accent)] pb-2">
              <h2 className="font-doc text-2xl font-semibold text-[var(--text)]">
                {section.title}
              </h2>
              {section.points.length > 0 ? (
                <span className="text-xs font-medium text-[var(--dim)]">
                  {
                    section.points.filter((p) =>
                      isPointFilled(
                        values,
                        p,
                        parentSubFields(format.name, section, p),
                      ),
                    ).length
                  }
                  /{section.points.length} poin terisi
                </span>
              ) : null}
            </div>
            {section.note ? (
              <p className="mt-2 text-sm text-[var(--dim)] italic">{section.note}</p>
            ) : null}
            <div className="mt-4 space-y-5">
              {section.points.map((point, pIdx) => {
                const subs = parentSubFields(format.name, section, point);
                if (subs) {
                  const letter = String.fromCharCode(65 + pIdx);
                  const heading = point.label.replace(/\s*\([^)]*\)\s*$/, "");
                  return (
                    <div
                      key={point.key}
                      role="group"
                      aria-label={`${letter}. ${heading}`}
                      className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-4"
                    >
                      <p className="text-base font-semibold text-[var(--text)]">
                        {letter}. {heading}
                      </p>
                      <div className="mt-3 space-y-3">
                        {subs.map((sub) => (
                          <div key={sub.key}>
                            <label
                              htmlFor={`poin-${draftId}-${point.key}-${sub.key}`}
                              className="text-sm font-medium text-[var(--text)]"
                            >
                              {sub.label}
                            </label>
                            <input
                              id={`poin-${draftId}-${point.key}-${sub.key}`}
                              className={`${inputCls} mt-1`}
                              maxLength={20000}
                              value={values[`${point.key}.${sub.key}`] ?? ""}
                              onChange={(e) => {
                                markDirty();
                                setValues((prev) => ({
                                  ...prev,
                                  [`${point.key}.${sub.key}`]: e.target.value,
                                }));
                              }}
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                }
                return (
                <div key={point.key}>
                  <label
                    htmlFor={`poin-${draftId}-${point.key}`}
                    className="text-base font-medium text-[var(--text)]"
                  >
                    {point.label}
                  </label>
                  {point.hint ? (
                    <p className="mt-0.5 text-sm text-[var(--dim)]">{point.hint}</p>
                  ) : null}
                  {point.kind === "singkat" ? (
                    <input
                      id={`poin-${draftId}-${point.key}`}
                      className={`${inputCls} mt-1.5`}
                      maxLength={20000}
                      value={values[point.key] ?? ""}
                      onChange={(e) => {
                        markDirty();
                        setValues((prev) => ({ ...prev, [point.key]: e.target.value }));
                      }}
                    />
                  ) : (
                    <textarea
                      id={`poin-${draftId}-${point.key}`}
                      className={`${inputCls} mt-1.5 min-h-28`}
                      rows={4}
                      maxLength={20000}
                      placeholder="Ketik poin mentahnya di sini…"
                      value={values[point.key] ?? ""}
                      onChange={(e) => {
                        markDirty();
                        setValues((prev) => ({ ...prev, [point.key]: e.target.value }));
                      }}
                    />
                  )}
                </div>
                );
              })}
              {section.points.length === 0 ? (
                <p className="text-sm text-[var(--dim)]">
                  Bab ini belum punya poin. Tambahkan lewat “Ubah format”.
                </p>
              ) : null}
            </div>
            <span className="sr-only">Akhir bab {sIdx + 1}</span>
          </section>
        ))}
      </div>

      <div className="mt-10 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-5 py-4">
        <h2 className="font-doc text-xl font-semibold text-[var(--text)]">
          Langkah 3 — Kirim
        </h2>
        {status === "isian" ? (
          <>
            <p className="mt-2 text-sm text-[var(--dim)]">
              Ketik inti kalimatnya bebas urutannya — bab mana pun boleh didahulukan.
              Kalau sudah cukup, tekan Kirim. Setelah terkirim, tekan “Proses
              sekarang” agar murid pertama langsung memparafrasekan inti-inti itu
              mengikuti format{" "}
              <span className="font-medium text-[var(--text)]">{format.name}</span> dan
              hasilnya masuk ke folder Drive{" "}
              <span className="font-medium text-[var(--text)]">«{format.name}»</span>{" "}
              sebagai berkas{" "}
              <span className="font-medium text-[var(--text)]">{driveFileName}</span>.
            </p>
            <p className="mt-2 text-sm text-[var(--dim)]">
              Saat ini {filled} dari {total} poin terisi.
              {filled < total
                ? " Poin yang masih kosong ikut kosong di hasil parafrase."
                : " Semua poin sudah terisi."}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                className={primaryBtn}
                disabled={submit.isPending}
                onClick={handleSubmit}
              >
                {submit.isPending ? "Mengirim…" : "Kirim untuk diparafrasekan"}
              </button>
              <button type="button" className={ghostBtn} onClick={onBack}>
                ← Kembali
              </button>
            </div>
          </>
        ) : status === "siap" ? (
          <>
            <p className="mt-2 text-sm text-[var(--text)]">
              <span className="font-semibold text-[var(--gold)]">Sudah terkirim.</span>{" "}
              {submittedAt
                ? `Terkirim ${dateFmt.format(new Date(submittedAt))} · `
                : ""}
              {filled} dari {total} poin terisi. Litmas ini menunggu diproses ke
              folder Drive{" "}
              <span className="font-medium">«{format.name}»</span> sebagai berkas{" "}
              <span className="font-medium">{driveFileName}</span>.
            </p>
            <div className="mt-3 rounded-lg bg-[var(--surface-alt)] px-4 py-3">
              <p className="text-sm font-medium text-[var(--text)]">
                Diproses kapan?
              </p>
              <ul className="mt-1 list-inside list-disc space-y-1 text-sm text-[var(--dim)]">
                <li>
                  Tekan “Proses sekarang” di bawah — parafrase langsung
                  dikerjakan sekarang juga, tanpa menunggu.
                </li>
                <li>
                  Prosesnya perlu beberapa menit. Aplikasi boleh ditutup,
                  proses tetap berjalan.
                </li>
                <li>
                  Setelah selesai, status di sini berubah sendiri menjadi “Sudah
                  di Drive” (halaman ini memeriksa otomatis), atau tekan “Cek
                  status” untuk memeriksa sekarang. Berkasnya juga bisa dibuka
                  dari daftar Litmas di beranda.
                </li>
              </ul>
            </div>
            {processFresh(processRequestedAt) ? (
              <p className="mt-2 text-sm font-medium text-[var(--gold)]">
                Sedang diproses — permintaan proses tercatat{" "}
                {processRequestedAt
                  ? dateFmt.format(new Date(processRequestedAt))
                  : ""}
                . Tunggu sampai status berubah menjadi “Sudah di Drive”.
              </p>
            ) : null}
            {changedAfterSubmit ? (
              <p className="mt-2 text-sm font-medium text-[var(--gold)]">
                Ada perubahan setelah pengiriman terakhir. Menekan “Proses
                sekarang” akan mengirim ulang isian terbaru dulu, baru
                memprosesnya.
              </p>
            ) : null}
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                className={primaryBtn}
                disabled={
                  processNow.isPending ||
                  submit.isPending ||
                  processFresh(processRequestedAt)
                }
                onClick={() => processNow.mutate()}
              >
                {processNow.isPending
                  ? "Meminta proses…"
                  : processFresh(processRequestedAt)
                    ? "Sedang diproses…"
                    : "Proses sekarang"}
              </button>
              <button
                type="button"
                className={ghostBtn}
                disabled={submit.isPending || processNow.isPending}
                onClick={handleSubmit}
              >
                {submit.isPending ? "Mengirim…" : "Kirim ulang"}
              </button>
              <button
                type="button"
                className={ghostBtn}
                disabled={query.isFetching}
                onClick={() => void query.refetch()}
              >
                {query.isFetching ? "Memeriksa…" : "Cek status"}
              </button>
              <button
                type="button"
                className={ghostBtn}
                disabled={setStatusMutation.isPending}
                onClick={() => setStatusMutation.mutate("isian")}
              >
                Tarik kembali pengiriman
              </button>
              <button type="button" className={ghostBtn} onClick={onBack}>
                ← Kembali
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="mt-2 text-sm text-[var(--text)]">
              <span className="font-semibold text-[var(--accent)]">
                Sudah diparafrasekan ke Drive.
              </span>{" "}
              Hasilnya tersimpan di folder{" "}
              <span className="font-medium">«{format.name}»</span> sebagai berkas{" "}
              <span className="font-medium">{driveFileName}</span>.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {driveUrl ? (
                <a
                  className={`${ghostBtn} inline-block`}
                  href={driveUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Buka berkas di Drive
                </a>
              ) : null}
              {driveFolderUrl ? (
                <a
                  className={`${ghostBtn} inline-block`}
                  href={driveFolderUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Buka Folder Drive
                </a>
              ) : null}
              <button type="button" className={ghostBtn} onClick={onBack}>
                ← Kembali
              </button>
            </div>
            <div className="mt-4 border-t border-[var(--border)] pt-4">
              <p className="text-sm text-[var(--dim)]">
                Mau diparafrasekan lagi — misalnya dengan gaya parafrase terbaru
                atau setelah isinya diubah? Tekan Kirim ulang: berkas yang sama
                di Drive dibuat ulang dari isian terbaru, nama dan tautannya
                tetap sama. Setelah terkirim ulang, tekan “Proses sekarang” di
                panel terkirim agar langsung diproses; aplikasi boleh ditutup
                selama proses berjalan.
              </p>
              <button
                type="button"
                className={`${primaryBtn} mt-3`}
                disabled={submit.isPending}
                onClick={handleSubmit}
              >
                {submit.isPending ? "Mengirim…" : "Kirim ulang"}
              </button>
            </div>
          </>
        )}
        {statusError ? (
          <p className="mt-3 text-sm font-medium text-red-700 dark:text-red-400">
            {statusError}
          </p>
        ) : null}
      </div>

      <div className="mt-8 border-t border-[var(--border)] pt-5">
        {confirmDelete ? (
          <div>
            <p className="text-sm text-[var(--text)]">
              Litmas untuk {clientName.trim() || "klien ini"} akan terhapus beserta semua
              isiannya. Yakin?
            </p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                className="rounded-lg bg-red-700 px-4 py-2 font-medium text-white disabled:opacity-50"
                disabled={remove.isPending}
                onClick={() => remove.mutate()}
              >
                Ya, hapus Litmas
              </button>
              <button
                type="button"
                className={ghostBtn}
                onClick={() => setConfirmDelete(false)}
              >
                Batal
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="text-sm font-medium text-red-700 dark:text-red-400"
            onClick={() => setConfirmDelete(true)}
          >
            Hapus Litmas ini
          </button>
        )}
      </div>
    </main>
  );
}

// ---------------------------------------------------------------------------
// Impor Word / PDF: the file is read in the browser and reduced to flat
// blocks (headings, paragraphs, tables) that the importDocxDraft action
// matches to the format's points. A .docx keeps its structure (heading
// styles, real tables). A PDF has no structure, so headings are inferred
// from font size / boldness and table rows from wide horizontal gaps
// between text runs on one line; PDFs whose text cannot be selected
// (scans/photos) yield no text at all and are reported as such.
// ---------------------------------------------------------------------------

type ImportItem =
  | { type: "heading"; text: string }
  | { type: "paragraph"; text: string }
  | { type: "table"; rows: string[][] };

type ImportResult = ApiResponse<typeof api, "importDocxDraft">;

function wAttr(el: Element, name: string): string {
  return el.getAttribute(`w:${name}`) ?? el.getAttribute(name) ?? "";
}

function paragraphText(p: Element): string {
  let text = "";
  const walk = (node: Node) => {
    node.childNodes.forEach((child) => {
      if (child.nodeType !== 1) return;
      const el = child as Element;
      if (el.tagName === "w:t") text += el.textContent ?? "";
      else if (el.tagName === "w:tab") text += " ";
      else if (el.tagName === "w:br") text += "\n";
      else walk(el);
    });
  };
  walk(p);
  return text;
}

function paragraphIsBold(p: Element): boolean {
  const runs = p.getElementsByTagName("w:r");
  let sawText = false;
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    if (!run) continue;
    const ts = run.getElementsByTagName("w:t");
    let runText = "";
    for (let j = 0; j < ts.length; j++) runText += ts[j]?.textContent ?? "";
    if (!runText.trim()) continue;
    sawText = true;
    const b = run.getElementsByTagName("w:b")[0];
    if (!b) return false;
    const val = wAttr(b, "val");
    if (val === "false" || val === "0") return false;
  }
  return sawText;
}

// Minimal ZIP reader for the one entry a .docx import needs
// (word/document.xml), using the browser's built-in deflate support.
async function unzipEntry(
  bytes: Uint8Array,
  wanted: string,
): Promise<Uint8Array | null> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  const scanFloor = Math.max(0, bytes.length - 22 - 65536);
  for (let i = bytes.length - 22; i >= scanFloor; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Bukan berkas zip yang valid.");
  const count = view.getUint16(eocd + 10, true);
  let off = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(off, true) !== 0x02014b50) break;
    const method = view.getUint16(off + 10, true);
    const compSize = view.getUint32(off + 20, true);
    const nameLen = view.getUint16(off + 28, true);
    const extraLen = view.getUint16(off + 30, true);
    const commentLen = view.getUint16(off + 32, true);
    const localOff = view.getUint32(off + 42, true);
    const name = decoder.decode(bytes.subarray(off + 46, off + 46 + nameLen));
    if (name === wanted) {
      const localNameLen = view.getUint16(localOff + 26, true);
      const localExtraLen = view.getUint16(localOff + 28, true);
      const dataStart = localOff + 30 + localNameLen + localExtraLen;
      const comp = bytes.subarray(dataStart, dataStart + compSize);
      if (method === 0) return comp;
      if (method === 8) {
        const stream = new Blob([comp as BlobPart])
          .stream()
          .pipeThrough(new DecompressionStream("deflate-raw"));
        return new Uint8Array(await new Response(stream).arrayBuffer());
      }
      throw new Error("Metode kompresi zip tidak didukung.");
    }
    off += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

async function extractDocxItems(file: File): Promise<ImportItem[]> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const xmlBytes = await unzipEntry(bytes, "word/document.xml");
  if (!xmlBytes) throw new Error("document.xml missing");
  const xml = new TextDecoder().decode(xmlBytes);
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  const body = doc.getElementsByTagName("w:body")[0];
  if (!body) throw new Error("body missing");
  const items: ImportItem[] = [];
  body.childNodes.forEach((node) => {
    if (node.nodeType !== 1) return;
    const el = node as Element;
    if (el.tagName === "w:p") {
      const text = paragraphText(el).trim();
      if (!text) return;
      const pStyle = el.getElementsByTagName("w:pStyle")[0];
      const style = pStyle ? wAttr(pStyle, "val") : "";
      const isHeading =
        /^(heading|judul|title)/i.test(style) ||
        (text.length <= 120 && paragraphIsBold(el));
      items.push(
        isHeading ? { type: "heading", text } : { type: "paragraph", text },
      );
    } else if (el.tagName === "w:tbl") {
      const rows: string[][] = [];
      const trs = el.getElementsByTagName("w:tr");
      for (let i = 0; i < trs.length; i++) {
        const tr = trs[i];
        if (!tr) continue;
        const cells: string[] = [];
        const tcs = tr.getElementsByTagName("w:tc");
        for (let j = 0; j < tcs.length; j++) {
          const tc = tcs[j];
          if (!tc) continue;
          const ps = tc.getElementsByTagName("w:p");
          const parts: string[] = [];
          for (let k = 0; k < ps.length; k++) {
            const cellP = ps[k];
            if (!cellP) continue;
            const t = paragraphText(cellP).trim();
            if (t) parts.push(t);
          }
          cells.push(parts.join("\n"));
        }
        if (cells.some((c) => c.trim())) rows.push(cells);
      }
      if (rows.length > 0) items.push({ type: "table", rows });
    }
  });
  return items;
}

// ---------------------------------------------------------------------------
// PDF reading: a small built-in reader for text-based PDFs — the kind
// whose text can be selected, e.g. exported from Word. (pdf.js cannot be
// bundled here: it relies on Function(), which the client bundle
// forbids.) The reader walks the PDF's own objects: it inflates the
// FlateDecode streams, reads each font's ToUnicode map to turn glyph
// codes back into text, and replays the content streams' text operators
// (Tf/Tm/Td/Tj/TJ) into positioned runs. Lines are rebuilt from run
// coordinates, headings are inferred from font size and boldness
// relative to the document's body size, and a line split into segments
// by a wide horizontal gap is treated as a table row; the server then
// maps or reports those rows exactly like Word tables. A scanned or
// photographed PDF contains images, not text operators, so it yields
// (almost) no text and is reported as an unreadable scan.
// ---------------------------------------------------------------------------

const PDF_NO_TEXT = "PDF_NO_TEXT";

type PdfRun = {
  str: string;
  x: number;
  y: number;
  size: number;
  bold: boolean;
  width: number;
};

type PdfLine = {
  text: string;
  size: number;
  bold: boolean;
  cells: string[];
  gapBefore: number;
};

type PdfFont = {
  cmap: Map<number, string> | null;
  twoByte: boolean;
  bold: boolean;
};

function bytesToLatin1(bytes: Uint8Array): string {
  // Byte-for-byte latin1 view (string index === byte offset), built in
  // small chunks without spreading the array into fromCharCode.
  const parts: string[] = [];
  const CHUNK = 8192;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    let s = "";
    const end = Math.min(i + CHUNK, bytes.length);
    for (let j = i; j < end; j++) s += String.fromCharCode(bytes[j] ?? 0);
    parts.push(s);
  }
  return parts.join("");
}

async function inflateBytes(data: Uint8Array): Promise<Uint8Array | null> {
  try {
    const stream = new Blob([data as BlobPart])
      .stream()
      .pipeThrough(new DecompressionStream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

function hexToText(hex: string): string {
  const clean = hex.replace(/[^0-9a-fA-F]/g, "");
  let out = "";
  for (let i = 0; i + 4 <= clean.length; i += 4) {
    out += String.fromCharCode(parseInt(clean.slice(i, i + 4), 16));
  }
  return out;
}

// Parses a font's ToUnicode CMap (bfchar / bfrange) into code -> text.
function parseCMap(text: string): Map<number, string> {
  const map = new Map<number, string>();
  const pairRe = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g;
  let sec: RegExpExecArray | null;
  const charSecRe = /beginbfchar([\s\S]*?)endbfchar/g;
  while ((sec = charSecRe.exec(text))) {
    const body = sec[1] ?? "";
    let m: RegExpExecArray | null;
    pairRe.lastIndex = 0;
    while ((m = pairRe.exec(body))) {
      map.set(parseInt(m[1] ?? "0", 16), hexToText(m[2] ?? ""));
    }
  }
  const rangeSecRe = /beginbfrange([\s\S]*?)endbfrange/g;
  const rangeRe =
    /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(\[[^\]]*\]|<[0-9a-fA-F]+>)/g;
  while ((sec = rangeSecRe.exec(text))) {
    const body = sec[1] ?? "";
    let m: RegExpExecArray | null;
    rangeRe.lastIndex = 0;
    while ((m = rangeRe.exec(body))) {
      const lo = parseInt(m[1] ?? "0", 16);
      const hi = parseInt(m[2] ?? "0", 16);
      const dst = m[3] ?? "";
      if (dst.startsWith("[")) {
        const parts = dst.match(/<([0-9a-fA-F]+)>/g) ?? [];
        parts.forEach((p, i) => {
          if (lo + i <= hi) map.set(lo + i, hexToText(p));
        });
      } else {
        const inner = dst.slice(1, -1);
        const base = parseInt(inner, 16);
        const width = inner.length;
        for (let code = lo; code <= hi && code - lo < 10000; code++) {
          map.set(
            code,
            hexToText((base + (code - lo)).toString(16).padStart(width, "0")),
          );
        }
      }
    }
  }
  return map;
}

type PdfObject = { num: number; dict: string; stream: Uint8Array | null };

function parsePdfObjects(
  bytes: Uint8Array,
  raw: string,
): Map<number, PdfObject> {
  const objects = new Map<number, PdfObject>();
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const num = parseInt(m[1] ?? "0", 10);
    const start = m.index + m[0].length;
    const endObj = raw.indexOf("endobj", start);
    if (endObj < 0) continue;
    const body = raw.slice(start, endObj);
    let dict = body;
    let stream: Uint8Array | null = null;
    const sIdx = body.indexOf("stream");
    if (sIdx >= 0) {
      dict = body.slice(0, sIdx);
      let dataStart = sIdx + 6;
      if (body[dataStart] === "\r") dataStart++;
      if (body[dataStart] === "\n") dataStart++;
      let dataEnd = body.lastIndexOf("endstream");
      // /Length may be an indirect reference ("3 0 R") — only a direct
      // number followed by another key or the dict end is a byte count.
      const lenMatch = /\/Length\s+(\d+)\s*(?=\/|>>)/.exec(dict);
      let exactLength = false;
      if (lenMatch) {
        const len = parseInt(lenMatch[1] ?? "0", 10);
        if (len > 0 && dataStart + len <= body.length) {
          dataEnd = dataStart + len;
          exactLength = true;
        }
      }
      if (!exactLength) {
        // The line break right before "endstream" is not stream data;
        // strict inflate implementations reject it as trailing junk.
        while (
          dataEnd > dataStart &&
          (body[dataEnd - 1] === "\n" || body[dataEnd - 1] === "\r")
        ) {
          dataEnd--;
        }
      }
      if (dataEnd >= dataStart) {
        // raw is a latin1 view of bytes, so string offsets are byte offsets.
        stream = bytes.subarray(start + dataStart, start + dataEnd);
      }
    }
    objects.set(num, { num, dict, stream });
  }
  return objects;
}

async function decodePdfStream(obj: PdfObject): Promise<string | null> {
  if (!obj.stream) return null;
  if (/FlateDecode/.test(obj.dict)) {
    const inflated = await inflateBytes(obj.stream);
    return inflated ? bytesToLatin1(inflated) : null;
  }
  if (/\/Filter/.test(obj.dict)) return null; // images etc. — not text
  return bytesToLatin1(obj.stream);
}

function refOf(text: string, key: string): number | null {
  const m = new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R`).exec(text);
  return m ? parseInt(m[1] ?? "0", 10) : null;
}

// The balanced << ... >> dictionary starting at or after `from`.
function balancedDict(text: string, from: number): string {
  const start = text.indexOf("<<", from);
  if (start < 0) return "";
  let depth = 0;
  for (let i = start; i < text.length - 1; i++) {
    const two = text.slice(i, i + 2);
    if (two === "<<") {
      depth++;
      i++;
    } else if (two === ">>") {
      depth--;
      i++;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return text.slice(start);
}

function resourcesText(
  dict: string,
  objects: Map<number, PdfObject>,
): string {
  const ref = refOf(dict, "Resources");
  if (ref !== null) return objects.get(ref)?.dict ?? "";
  const idx = dict.indexOf("/Resources");
  return idx >= 0 ? balancedDict(dict, idx) : "";
}

function fontRefsFromResources(
  resText: string,
  objects: Map<number, PdfObject>,
): Map<string, number> {
  const map = new Map<string, number>();
  const fontIdx = resText.indexOf("/Font");
  if (fontIdx < 0) return map;
  const after = resText.slice(fontIdx + 5);
  const ref = /^\s*(\d+)\s+\d+\s+R/.exec(after);
  const dictText = ref
    ? (objects.get(parseInt(ref[1] ?? "0", 10))?.dict ?? "")
    : balancedDict(resText, fontIdx);
  const pairRe = /\/([A-Za-z0-9]+)\s+(\d+)\s+\d+\s+R/g;
  let pm: RegExpExecArray | null;
  while ((pm = pairRe.exec(dictText))) {
    map.set(pm[1] ?? "", parseInt(pm[2] ?? "0", 10));
  }
  return map;
}

async function buildPdfFont(
  objNum: number,
  objects: Map<number, PdfObject>,
): Promise<PdfFont> {
  const obj = objects.get(objNum);
  if (!obj) return { cmap: null, twoByte: false, bold: false };
  const baseFont =
    /\/BaseFont\s*\/([^\s/<>\[\]()]+)/.exec(obj.dict)?.[1] ?? "";
  const bold = /bold/i.test(baseFont);
  let cmap: Map<number, string> | null = null;
  const tuRef = refOf(obj.dict, "ToUnicode");
  if (tuRef !== null) {
    const tuObj = objects.get(tuRef);
    if (tuObj) {
      const text = await decodePdfStream(tuObj);
      if (text) cmap = parseCMap(text);
    }
  }
  let twoByte = /\/Type0/.test(obj.dict) || /Identity-H/.test(obj.dict);
  if (cmap && !twoByte) {
    for (const k of cmap.keys()) {
      if (k > 0xff) {
        twoByte = true;
        break;
      }
    }
  }
  return { cmap, twoByte, bold };
}

function decodeGlyphBytes(bytesArr: number[], font: PdfFont | undefined): string {
  if (!font?.cmap) {
    return bytesArr.map((b) => String.fromCharCode(b)).join("");
  }
  const cmap = font.cmap;
  let out = "";
  if (font.twoByte) {
    for (let i = 0; i + 1 < bytesArr.length; i += 2) {
      const code = ((bytesArr[i] ?? 0) << 8) | (bytesArr[i + 1] ?? 0);
      out += cmap.get(code) ?? "";
    }
  } else {
    for (const b of bytesArr) out += cmap.get(b) ?? String.fromCharCode(b);
  }
  return out;
}

// --- Content-stream tokenizer + text operator replay ----------------------

type Tok =
  | { t: "str"; bytes: number[] }
  | { t: "num"; v: number }
  | { t: "name"; v: string }
  | { t: "arr"; items: Tok[] }
  | { t: "op"; v: string };

function tokenizeContent(text: string): Tok[] {
  const toks: Tok[] = [];
  const isWs = (c: string) =>
    c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f" || c === "\0";
  const isDelim = (c: string) =>
    isWs(c) || "()<>[]{}/%".includes(c);
  let i = 0;
  const readString = (): number[] => {
    // text[i] === "("
    const out: number[] = [];
    let depth = 1;
    i++;
    while (i < text.length && depth > 0) {
      const c = text[i] ?? "";
      if (c === "\\") {
        const n = text[i + 1] ?? "";
        if (n === "n") { out.push(10); i += 2; }
        else if (n === "r") { out.push(13); i += 2; }
        else if (n === "t") { out.push(9); i += 2; }
        else if (n === "b") { out.push(8); i += 2; }
        else if (n === "f") { out.push(12); i += 2; }
        else if (n === "(" || n === ")" || n === "\\") {
          out.push(n.charCodeAt(0));
          i += 2;
        } else if (n >= "0" && n <= "7") {
          let j = i + 1;
          let oct = "";
          while (j < text.length && oct.length < 3) {
            const d = text[j] ?? "";
            if (d < "0" || d > "7") break;
            oct += d;
            j++;
          }
          out.push(parseInt(oct, 8) & 0xff);
          i = j;
        } else if (n === "\n") {
          i += 2;
        } else if (n === "\r") {
          i += text[i + 2] === "\n" ? 3 : 2;
        } else {
          out.push(n.charCodeAt(0));
          i += 2;
        }
      } else if (c === "(") {
        depth++;
        out.push(40);
        i++;
      } else if (c === ")") {
        depth--;
        if (depth > 0) out.push(41);
        i++;
      } else {
        out.push(c.charCodeAt(0) & 0xff);
        i++;
      }
    }
    return out;
  };
  const readHex = (): number[] => {
    // text[i] === "<" (single)
    i++;
    let hex = "";
    while (i < text.length && text[i] !== ">") {
      const c = text[i] ?? "";
      if (/[0-9a-fA-F]/.test(c)) hex += c;
      i++;
    }
    i++; // ">"
    if (hex.length % 2 === 1) hex += "0";
    const out: number[] = [];
    for (let k = 0; k + 2 <= hex.length; k += 2) {
      out.push(parseInt(hex.slice(k, k + 2), 16));
    }
    return out;
  };
  const readArray = (): Tok[] => {
    // text[i] === "["
    i++;
    const items: Tok[] = [];
    while (i < text.length) {
      const c = text[i] ?? "";
      if (isWs(c)) { i++; continue; }
      if (c === "]") { i++; break; }
      if (c === "(") { items.push({ t: "str", bytes: readString() }); continue; }
      if (c === "<" && text[i + 1] !== "<") {
        items.push({ t: "str", bytes: readHex() });
        continue;
      }
      let j = i;
      while (j < text.length && !isDelim(text[j] ?? "")) j++;
      const word = text.slice(i, j);
      i = j;
      if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) {
        items.push({ t: "num", v: parseFloat(word) });
      } else if (word) {
        items.push({ t: "op", v: word });
      }
    }
    return items;
  };
  while (i < text.length) {
    const c = text[i] ?? "";
    if (isWs(c)) { i++; continue; }
    if (c === "%") {
      while (i < text.length && text[i] !== "\n" && text[i] !== "\r") i++;
      continue;
    }
    if (c === "(") { toks.push({ t: "str", bytes: readString() }); continue; }
    if (c === "<") {
      if (text[i + 1] === "<") { toks.push({ t: "op", v: "<<" }); i += 2; continue; }
      toks.push({ t: "str", bytes: readHex() });
      continue;
    }
    if (c === ">") { toks.push({ t: "op", v: ">>" }); i += 2; continue; }
    if (c === "[") { toks.push({ t: "arr", items: readArray() }); continue; }
    if (c === "]") { toks.push({ t: "op", v: "]" }); i++; continue; }
    if (c === "/") {
      let j = i + 1;
      while (j < text.length && !isDelim(text[j] ?? "")) j++;
      toks.push({ t: "name", v: text.slice(i + 1, j) });
      i = j;
      continue;
    }
    let j = i;
    while (j < text.length && !isDelim(text[j] ?? "")) j++;
    const word = text.slice(i, j);
    i = j;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) {
      toks.push({ t: "num", v: parseFloat(word) });
    } else if (word) {
      toks.push({ t: "op", v: word });
    }
  }
  return toks;
}

function runsFromContent(text: string, fonts: Map<string, PdfFont>): PdfRun[] {
  const toks = tokenizeContent(text);
  const runs: PdfRun[] = [];
  let stack: Tok[] = [];
  let fontName = "";
  let fontSize = 0;
  let x = 0;
  let y = 0;
  let lineX = 0;
  let lineY = 0;
  let leading = 0;
  let tmScale = 1;

  const emit = (str: string) => {
    if (!str) return;
    const size = fontSize * tmScale || 10;
    const width = str.length * size * 0.5;
    runs.push({ str, x, y, size, bold: fonts.get(fontName)?.bold ?? false, width });
    x += width;
  };
  const newLine = () => {
    lineY -= leading || fontSize * tmScale * 1.2 || 12;
    x = lineX;
    y = lineY;
  };
  const lastStr = (): number[] | null => {
    for (let k = stack.length - 1; k >= 0; k--) {
      const s = stack[k];
      if (s?.t === "str") return s.bytes;
    }
    return null;
  };

  for (const tok of toks) {
    if (tok.t !== "op") {
      stack.push(tok);
      continue;
    }
    const nums: number[] = [];
    for (const s of stack) if (s.t === "num") nums.push(s.v);
    switch (tok.v) {
      case "BT":
        // A new text object restarts the line matrix at the origin;
        // Td/Tm inside it are relative to that, not to the last block.
        lineX = 0;
        lineY = 0;
        x = 0;
        y = 0;
        tmScale = 1;
        break;
      case "Tf": {
        const nm = stack.find((s) => s.t === "name");
        if (nm?.t === "name") fontName = nm.v;
        fontSize = nums[nums.length - 1] ?? fontSize;
        break;
      }
      case "Tm": {
        if (nums.length >= 6) {
          tmScale = Math.hypot(nums[1] ?? 0, nums[3] ?? 0) || 1;
          lineX = x = nums[4] ?? 0;
          lineY = y = nums[5] ?? 0;
        }
        break;
      }
      case "Td":
      case "TD": {
        if (nums.length >= 2) {
          lineX += nums[0] ?? 0;
          lineY += nums[1] ?? 0;
          x = lineX;
          y = lineY;
          if (tok.v === "TD") leading = -(nums[1] ?? 0);
        }
        break;
      }
      case "TL":
        leading = nums[0] ?? leading;
        break;
      case "T*":
        newLine();
        break;
      case "Tj": {
        const b = lastStr();
        if (b) emit(decodeGlyphBytes(b, fonts.get(fontName)));
        break;
      }
      case "TJ": {
        const arr = stack.find((s) => s.t === "arr");
        if (arr?.t === "arr") {
          const parts: string[] = [];
          for (const item of arr.items) {
            if (item.t === "str") {
              parts.push(decodeGlyphBytes(item.bytes, fonts.get(fontName)));
            } else if (item.t === "num" && item.v < -100) {
              parts.push(" ");
            }
          }
          emit(parts.join(""));
        }
        break;
      }
      case "'": {
        newLine();
        const b = lastStr();
        if (b) emit(decodeGlyphBytes(b, fonts.get(fontName)));
        break;
      }
      case '"': {
        newLine();
        const b = lastStr();
        if (b) emit(decodeGlyphBytes(b, fonts.get(fontName)));
        break;
      }
      default:
        break;
    }
    stack = [];
  }
  return runs;
}

// Rebuilds visual lines from positioned runs. PDF y grows upwards, so a
// new line sits below the previous one (smaller y).
function linesFromRuns(runs: PdfRun[]): PdfLine[] {
  const sorted = [...runs].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: PdfLine[] = [];
  let group: PdfRun[] = [];
  let prevY: number | null = null;
  let prevSize = 0;
  const flush = () => {
    if (group.length === 0) return;
    const ordered = [...group].sort((a, b) => a.x - b.x);
    const size = Math.max(...ordered.map((g) => g.size));
    const first = ordered[0];
    const gapBefore =
      prevY === null || !first
        ? size * 2
        : Math.max(0, prevY - first.y - prevSize);
    let text = "";
    const cells: string[] = [];
    let cell = "";
    let prevEnd: number | null = null;
    for (const g of ordered) {
      if (prevEnd !== null) {
        const gap = g.x - prevEnd;
        if (gap > Math.max(20, size * 1.8)) {
          if (cell.trim()) cells.push(cell.trim());
          cell = "";
          text += "\t";
        } else if (
          gap > size * 0.22 &&
          !text.endsWith(" ") &&
          !g.str.startsWith(" ")
        ) {
          text += " ";
          cell += " ";
        }
      }
      text += g.str;
      cell += g.str;
      prevEnd = g.x + g.width;
    }
    if (cell.trim()) cells.push(cell.trim());
    const clean = text.replace(/\t+/g, "\t").trim();
    if (clean) {
      lines.push({
        text: clean,
        size,
        bold: ordered.some((g) => g.bold && g.str.trim().length > 0),
        cells,
        gapBefore,
      });
    }
    if (first) {
      prevY = first.y;
      prevSize = size;
    }
    group = [];
  };
  for (const run of sorted) {
    const anchor = group[0];
    if (anchor && Math.abs(run.y - anchor.y) > Math.max(2, run.size * 0.4)) {
      flush();
    }
    group.push(run);
  }
  flush();
  return lines;
}

// Pages in document order (catalog -> Pages tree), each with the
// resources text it inherits, so fonts resolve per page.
function pdfPages(
  objects: Map<number, PdfObject>,
): { num: number; resources: string }[] {
  const pages: { num: number; resources: string }[] = [];
  const visit = (num: number, inheritedRes: string, depth: number) => {
    if (depth > 16) return;
    const obj = objects.get(num);
    if (!obj) return;
    const own = obj.dict.includes("/Resources")
      ? resourcesText(obj.dict, objects)
      : "";
    const res = own || inheritedRes;
    const isPage =
      /\/Type\s*\/Page\b/.test(obj.dict) && !/\/Type\s*\/Pages\b/.test(obj.dict);
    if (isPage) {
      pages.push({ num, resources: res });
      return;
    }
    const kidsIdx = obj.dict.indexOf("/Kids");
    if (kidsIdx >= 0) {
      const end = obj.dict.indexOf("]", kidsIdx);
      const arrText = obj.dict.slice(kidsIdx, end >= 0 ? end + 1 : undefined);
      const refRe = /(\d+)\s+\d+\s+R/g;
      let km: RegExpExecArray | null;
      while ((km = refRe.exec(arrText))) {
        visit(parseInt(km[1] ?? "0", 10), res, depth + 1);
      }
    }
  };
  let root: number | null = null;
  for (const obj of objects.values()) {
    if (/\/Type\s*\/Catalog/.test(obj.dict)) {
      root = refOf(obj.dict, "Pages");
      if (root !== null) break;
    }
  }
  if (root !== null) visit(root, "", 0);
  if (pages.length === 0) {
    for (const obj of objects.values()) {
      if (
        /\/Type\s*\/Page\b/.test(obj.dict) &&
        !/\/Type\s*\/Pages\b/.test(obj.dict)
      ) {
        pages.push({
          num: obj.num,
          resources: resourcesText(obj.dict, objects),
        });
      }
    }
  }
  return pages;
}

function contentRefs(dict: string): number[] {
  const idx = dict.indexOf("/Contents");
  if (idx < 0) return [];
  const after = dict.slice(idx + 9);
  const single = /^\s*(\d+)\s+\d+\s+R/.exec(after);
  if (single) return [parseInt(single[1] ?? "0", 10)];
  const end = after.indexOf("]");
  const arrText = end >= 0 ? after.slice(0, end) : after.slice(0, 300);
  const refs: number[] = [];
  const re = /(\d+)\s+\d+\s+R/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(arrText))) refs.push(parseInt(m[1] ?? "0", 10));
  return refs;
}

async function extractPdfItems(file: File): Promise<ImportItem[]> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const raw = bytesToLatin1(bytes);
  if (!raw.startsWith("%PDF")) throw new Error("not a pdf");
  const objects = parsePdfObjects(bytes, raw);

  const fontCache = new Map<number, PdfFont>();
  const getFont = async (num: number): Promise<PdfFont> => {
    const cached = fontCache.get(num);
    if (cached) return cached;
    const built = await buildPdfFont(num, objects);
    fontCache.set(num, built);
    return built;
  };

  const lines: PdfLine[] = [];
  let totalChars = 0;
  for (const page of pdfPages(objects)) {
    const pageObj = objects.get(page.num);
    if (!pageObj) continue;
    const fonts = new Map<string, PdfFont>();
    for (const [name, num] of fontRefsFromResources(page.resources, objects)) {
      fonts.set(name, await getFont(num));
    }
    let runs: PdfRun[] = [];
    for (const cref of contentRefs(pageObj.dict)) {
      const cobj = objects.get(cref);
      if (!cobj) continue;
      const ctext = await decodePdfStream(cobj);
      if (ctext) runs = runs.concat(runsFromContent(ctext, fonts));
    }
    totalChars += runs.reduce((s, r) => s + r.str.trim().length, 0);
    lines.push(...linesFromRuns(runs));
  }

  // A scanned/photographed PDF contains images, not text: the reader
  // finds (almost) nothing to select. Report that instead of importing
  // air.
  if (totalChars < 40 || lines.length === 0) {
    throw new Error(PDF_NO_TEXT);
  }

  // Body size: the font size carrying the most text.
  const weight = new Map<number, number>();
  for (const line of lines) {
    const key = Math.round(line.size * 2) / 2;
    weight.set(key, (weight.get(key) ?? 0) + line.text.length);
  }
  let bodySize = 11;
  let bestWeight = -1;
  for (const [size, w] of weight) {
    if (w > bestWeight) {
      bestWeight = w;
      bodySize = size;
    }
  }

  const isHeading = (line: PdfLine): boolean => {
    if (line.text.length > 140) return false;
    if (line.size >= bodySize * 1.12) return true;
    // Bold lines at (near) body size read as headings when they stand
    // apart from the text above and do not end like a sentence.
    return (
      line.bold &&
      line.size >= bodySize * 0.95 &&
      line.gapBefore >= line.size * 0.7 &&
      !/[.,;:]$/.test(line.text)
    );
  };

  const items: ImportItem[] = [];
  let paragraph = "";
  let tableRows: string[][] = [];
  const flushParagraph = () => {
    if (paragraph.trim())
      items.push({ type: "paragraph", text: paragraph.trim() });
    paragraph = "";
  };
  const flushTable = () => {
    if (tableRows.length > 0) items.push({ type: "table", rows: tableRows });
    tableRows = [];
  };
  const LABEL_VALUE = /^\S[^:]{1,58}:\s/;
  for (const line of lines) {
    if (isHeading(line)) {
      flushParagraph();
      flushTable();
      items.push({ type: "heading", text: line.text.replace(/\t/g, " ") });
      continue;
    }
    if (line.cells.length >= 2) {
      flushParagraph();
      tableRows.push(line.cells);
      continue;
    }
    flushTable();
    const blankBefore = line.gapBefore > line.size * 1.7;
    if (!paragraph) {
      paragraph = line.text;
    } else if (blankBefore) {
      // A blank line above this one ends the previous paragraph.
      flushParagraph();
      paragraph = line.text;
    } else if (LABEL_VALUE.test(line.text) || paragraph.endsWith(":")) {
      paragraph += `\n${line.text}`;
    } else {
      paragraph += ` ${line.text}`;
    }
  }
  flushParagraph();
  flushTable();
  return items;
}

function ImportView({
  initialFormatId,
  navigate,
}: {
  initialFormatId: number;
  navigate: (v: View) => void;
}) {
  const queryClient = useQueryClient();
  const formats = useQuery({
    queryKey: ["formats"],
    queryFn: () => api.listFormats({}),
  });
  const [formatId, setFormatId] = useState(initialFormatId);
  const formatDetail = useQuery({
    queryKey: ["format", formatId],
    queryFn: () => api.getFormat({ id: formatId }),
    enabled: formatId > 0,
  });

  const [fileName, setFileName] = useState("");
  const [items, setItems] = useState<ImportItem[] | null>(null);
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState("");
  const [result, setResult] = useState<ImportResult | null>(null);
  const [placed, setPlaced] = useState<ReadonlySet<number>>(new Set());
  const [targets, setTargets] = useState<Record<number, string>>({});
  const [filledNow, setFilledNow] = useState<number | null>(null);
  const [placeError, setPlaceError] = useState("");

  const doImport = useMutation({
    mutationFn: async () =>
      await api.importDocxDraft({
        formatId,
        fileName,
        items: items ?? [],
      }),
    onSuccess: (data) => {
      setResult(data);
      setFilledNow(data.filled);
      setPlaced(new Set());
      setTargets({});
      void queryClient.invalidateQueries({ queryKey: ["drafts"] });
    },
  });

  const place = useMutation({
    mutationFn: async (args: { index: number; pointKey: string; text: string }) =>
      await api.placeImportBlock({
        draftId: result?.draft_id ?? 0,
        pointKey: args.pointKey,
        text: args.text,
      }),
    onSuccess: (data, args) => {
      setPlaced((prev) => new Set(prev).add(args.index));
      setFilledNow(data.filled);
      setPlaceError("");
      void queryClient.invalidateQueries({ queryKey: ["drafts"] });
    },
    onError: (e) =>
      setPlaceError(e instanceof Error ? e.message : "Penempatan gagal. Coba lagi."),
  });

  async function handleFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const isDocx = /\.docx$/i.test(file.name);
    const isPdf = /\.pdf$/i.test(file.name);
    if (!isDocx && !isPdf) {
      setParseError("Berkas harus berformat .docx (Word) atau .pdf.");
      return;
    }
    setParsing(true);
    setParseError("");
    setResult(null);
    setItems(null);
    try {
      const extracted = isPdf
        ? await extractPdfItems(file)
        : await extractDocxItems(file);
      if (extracted.length === 0) {
        setParseError("Isi dokumen tidak terbaca atau kosong.");
      } else {
        setItems(extracted);
        setFileName(file.name);
      }
    } catch (err) {
      if (isPdf && err instanceof Error && err.message === PDF_NO_TEXT) {
        setParseError(
          "PDF ini tidak memuat teks yang bisa dibaca — kemungkinan besar hasil scan atau foto, yang isinya gambar, bukan teks. PDF seperti itu tidak bisa diimpor. Coba impor berkas Word aslinya, atau PDF hasil export dari Word yang teksnya bisa dipilih.",
        );
      } else if (isPdf) {
        setParseError(
          "Berkas tidak bisa dibaca sebagai PDF. Periksa lagi berkasnya — pastikan tidak rusak dan teksnya bisa dipilih.",
        );
      } else {
        setParseError(
          "Berkas tidak bisa dibaca sebagai dokumen Word (.docx). Periksa lagi berkasnya.",
        );
      }
    }
    setParsing(false);
  }

  const formatList = formats.data?.formats ?? [];
  const headingsFound = (items ?? []).filter((i) => i.type === "heading");
  const paragraphCount = (items ?? []).filter((i) => i.type === "paragraph").length;
  const tableCount = (items ?? []).filter((i) => i.type === "table").length;
  const structure = formatDetail.data?.format.structure ?? [];
  const unplacedCount = result
    ? result.unmatched.filter((_, i) => !placed.has(i)).length
    : 0;

  return (
    <main className="mx-auto w-full max-w-3xl px-4 pb-10">
      <div className="pt-6">
        <button
          type="button"
          className={smallGhostBtn}
          onClick={() => navigate({ name: "home" })}
        >
          ← Kembali
        </button>
        <h1 className="font-doc mt-4 text-3xl font-semibold text-[var(--text)]">
          Impor Word / PDF
        </h1>
        <p className="mt-2 text-base text-[var(--dim)]">
          Unggah berkas Word (.docx) atau PDF yang sudah berisi ketikan Litmas.
          Judul-judul bagian di berkas dicocokkan dengan poin-poin format tujuan,
          lalu isinya menjadi draf baru — tinggal periksa, edit, dan Kirim seperti
          biasa. Bagian yang tidak cocok tidak dibuang: ditampilkan di bawah hasil
          impor untuk ditempatkan manual. Untuk PDF, yang bisa diimpor adalah PDF
          yang teksnya bisa dipilih (misalnya hasil export dari Word); PDF hasil
          scan atau foto tidak bisa dibaca karena isinya gambar.
        </p>
      </div>

      {!result ? (
        <div className="mt-6 space-y-5">
          <div>
            <label
              htmlFor="import-format"
              className="text-sm font-medium text-[var(--text)]"
            >
              Format tujuan
            </label>
            <select
              id="import-format"
              className={`${inputCls} mt-1`}
              value={formatId}
              onChange={(e) => setFormatId(Number(e.target.value))}
            >
              {formatList.map((f: FormatSummary) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <p className="text-sm font-medium text-[var(--text)]">Berkas Word atau PDF</p>
            <label
              className={`${ghostBtn} mt-2 inline-block cursor-pointer`}
              htmlFor="import-file"
            >
              {parsing ? "Membaca berkas…" : "Pilih berkas .docx atau .pdf"}
            </label>
            <input
              id="import-file"
              type="file"
              accept=".docx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              className="sr-only"
              onChange={handleFile}
            />
            {fileName && items ? (
              <p className="mt-2 text-sm text-[var(--dim)]">
                {fileName} — terbaca {headingsFound.length} judul bagian,{" "}
                {paragraphCount} paragraf, {tableCount} tabel.
              </p>
            ) : null}
          </div>

          {headingsFound.length > 0 ? (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-5 py-4">
              <p className="text-sm font-medium text-[var(--text)]">
                Judul bagian yang ditemukan di berkas
              </p>
              <ul className="mt-2 list-inside list-disc space-y-1 text-sm text-[var(--dim)]">
                {headingsFound.slice(0, 60).map((h, i) => (
                  <li key={i}>{h.type === "heading" ? h.text : ""}</li>
                ))}
                {headingsFound.length > 60 ? (
                  <li>…dan {headingsFound.length - 60} judul lain</li>
                ) : null}
              </ul>
            </div>
          ) : null}

          {parseError ? (
            <p className="text-sm font-medium text-red-700 dark:text-red-400">
              {parseError}
            </p>
          ) : null}
          {doImport.error ? (
            <p className="text-sm font-medium text-red-700 dark:text-red-400">
              {doImport.error instanceof Error
                ? doImport.error.message
                : "Impor gagal. Coba lagi."}
            </p>
          ) : null}

          <button
            type="button"
            className={primaryBtn}
            disabled={!items || items.length === 0 || doImport.isPending || parsing}
            onClick={() => doImport.mutate()}
          >
            {doImport.isPending ? "Mengimpor…" : "Impor menjadi draf baru"}
          </button>
        </div>
      ) : (
        <div className="mt-6 space-y-6">
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-5 py-4">
            <p className="font-doc text-xl font-semibold text-[var(--text)]">
              Impor selesai
            </p>
            <p className="mt-2 text-sm text-[var(--text)]">
              Draf baru dibuat untuk{" "}
              <span className="font-semibold">
                {result.client_name || "(nama klien tidak ditemukan di berkas)"}
              </span>
              . Saat ini{" "}
              <span className="font-semibold">
                {filledNow ?? result.filled} dari {result.total} poin terisi
              </span>
              , dan {result.unmatched.length} bagian tidak cocok dengan poin mana pun
              {unplacedCount > 0
                ? ` (${unplacedCount} masih menunggu ditempatkan di bawah).`
                : "."}
            </p>
            {result.matched.length > 0 ? (
              <div className="mt-3">
                <p className="text-sm font-medium text-[var(--text)]">
                  Bagian yang berhasil dicocokkan
                </p>
                <ul className="mt-1 space-y-1 text-sm text-[var(--dim)]">
                  {result.matched.map((m, i) => (
                    <li key={i}>
                      “{m.heading}” → poin{" "}
                      <span className="font-medium text-[var(--text)]">
                        {m.point_label}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                className={primaryBtn}
                onClick={() => navigate({ name: "draft", id: result.draft_id })}
              >
                Buka draf hasil impor
              </button>
              <button
                type="button"
                className={ghostBtn}
                onClick={() => navigate({ name: "home" })}
              >
                Kembali ke beranda
              </button>
            </div>
          </div>

          {result.unmatched.length > 0 ? (
            <section aria-label="Bagian yang tidak cocok">
              <h2 className="font-doc text-2xl font-semibold text-[var(--text)]">
                Bagian yang tidak cocok
              </h2>
              <p className="mt-1 text-sm text-[var(--dim)]">
                Bagian-bagian ini belum masuk ke poin mana pun. Pilih poin tujuannya,
                lalu tekan Tempatkan — isinya ditambahkan ke poin itu di draf.
              </p>
              {placeError ? (
                <p className="mt-2 text-sm font-medium text-red-700 dark:text-red-400">
                  {placeError}
                </p>
              ) : null}
              <ul className="mt-4 space-y-3">
                {result.unmatched.map((u, i) => {
                  const isPlaced = placed.has(i);
                  const target = targets[i] ?? "";
                  return (
                    <li
                      key={i}
                      className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-5 py-4"
                    >
                      <p className="font-medium text-[var(--text)]">{u.heading}</p>
                      <p className="mt-1 max-h-40 overflow-auto text-sm whitespace-pre-wrap text-[var(--dim)]">
                        {u.text}
                      </p>
                      {isPlaced ? (
                        <p className="mt-3 text-sm font-semibold text-[var(--accent)]">
                          Sudah ditempatkan ke draf.
                        </p>
                      ) : (
                        <div className="mt-3 flex flex-wrap items-end gap-2">
                          <label className="min-w-52 flex-1 text-sm font-medium text-[var(--text)]">
                            Tempatkan ke poin
                            <select
                              aria-label={`Poin tujuan untuk ${u.heading}`}
                              className={`${inputCls} mt-1`}
                              value={target}
                              onChange={(e) =>
                                setTargets((prev) => ({ ...prev, [i]: e.target.value }))
                              }
                            >
                              <option value="">— pilih poin —</option>
                              {structure.map((section) => (
                                <optgroup key={section.key} label={section.title}>
                                  {section.points.map((point) => (
                                    <option key={point.key} value={point.key}>
                                      {point.label}
                                    </option>
                                  ))}
                                </optgroup>
                              ))}
                            </select>
                          </label>
                          <button
                            type="button"
                            className={smallGhostBtn}
                            disabled={!target || place.isPending}
                            onClick={() =>
                              place.mutate({ index: i, pointKey: target, text: u.text })
                            }
                          >
                            Tempatkan
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </div>
      )}
    </main>
  );
}

// ---------------------------------------------------------------------------
// Background setting: guru picks the default background, a solid color, or
// an uploaded photo. The choice is stored server-side (see getBackground /
// setBackground) and applied to every screen by the App root.
// ---------------------------------------------------------------------------

const COLOR_PRESETS: { label: string; value: string }[] = [
  { label: "Putih kertas", value: "#faf9f6" },
  { label: "Biru pucat", value: "#dbe7f5" },
  { label: "Hijau sage", value: "#dde8d5" },
  { label: "Krem hangat", value: "#f3e9d2" },
  { label: "Abu lembut", value: "#e3e6ea" },
  { label: "Lavender", value: "#e4def2" },
  { label: "Biru malam", value: "#16283d" },
  { label: "Hijau hutan", value: "#1d2b21" },
  { label: "Arang", value: "#23262b" },
  { label: "Marun tua", value: "#331d22" },
];

function hexLuminance(hex: string): number {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex);
  if (!m || !m[1]) return 1;
  const n = parseInt(m[1], 16);
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return (
    0.2126 * channel((n >> 16) & 255) +
    0.7152 * channel((n >> 8) & 255) +
    0.0722 * channel(n & 255)
  );
}

// Solid-color backgrounds restyle the surface tokens so text and buttons
// stay readable on light and dark picks alike.
function solidBackgroundStyle(color: string): CSSProperties {
  if (hexLuminance(color) < 0.3) {
    return {
      backgroundColor: color,
      "--text": "#f2f0ea",
      "--dim": "#b7bec9",
      "--surface": "rgba(10, 12, 16, 0.55)",
      "--surface-alt": "rgba(255, 255, 255, 0.12)",
      "--border": "rgba(255, 255, 255, 0.28)",
      "--accent": "#a9c6e8",
      "--accent-soft": "rgba(169, 198, 232, 0.22)",
      "--gold": "#dcb95e",
      "--gold-soft": "rgba(220, 185, 94, 0.2)",
    } as CSSProperties;
  }
  return {
    backgroundColor: color,
    "--text": "#23272e",
    "--dim": "#59616d",
    "--surface": "rgba(255, 255, 255, 0.82)",
    "--surface-alt": "rgba(35, 39, 46, 0.07)",
    "--border": "rgba(35, 39, 46, 0.22)",
    "--accent": "#1e3a5f",
    "--accent-soft": "rgba(30, 58, 95, 0.12)",
    "--gold": "#8a6d1f",
    "--gold-soft": "rgba(164, 131, 47, 0.16)",
  } as CSSProperties;
}

// Downscale the picked photo (longest side 1600px, JPEG) so the upload
// stays small; returns the base64 payload the setBackground action expects.
async function fileToBackgroundImage(
  file: File,
): Promise<{ dataBase64: string; mimeType: string }> {
  const fallback = async () => {
    const buf = await file.arrayBuffer();
    return {
      dataBase64: bytesToBase64(new Uint8Array(buf)),
      mimeType: file.type || "image/jpeg",
    };
  };
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx2d = canvas.getContext("2d");
    if (!ctx2d) return await fallback();
    ctx2d.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.85),
    );
    if (!blob) return await fallback();
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error("read failed"));
      reader.readAsDataURL(blob);
    });
    return {
      dataBase64: dataUrl.slice(dataUrl.indexOf(",") + 1),
      mimeType: "image/jpeg",
    };
  } catch {
    return await fallback();
  }
}

function BackgroundSettings({ onBack }: { onBack: () => void }) {
  const queryClient = useQueryClient();
  const current = useQuery({
    queryKey: ["background"],
    queryFn: () => api.getBackground({}),
  });

  const [mode, setMode] = useState<BackgroundMode>("bawaan");
  const [color, setColor] = useState("#dbe7f5");
  const [image, setImage] = useState<{ dataBase64: string; mimeType: string } | null>(
    null,
  );
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const loadedRef = useRef(false);

  useEffect(() => {
    if (current.data && !loadedRef.current) {
      loadedRef.current = true;
      setMode(current.data.mode);
      if (current.data.color) setColor(current.data.color);
      setImagePreview(current.data.image_url);
    }
  }, [current.data]);

  const save = useMutation({
    mutationFn: async (target: {
      mode: BackgroundMode;
      color?: string;
      image?: { dataBase64: string; mimeType: string } | null;
    }) => {
      if (target.mode === "gambar" && target.image) {
        return await api.setBackground({ mode: target.mode, image: target.image });
      }
      if (target.mode === "warna") {
        return await api.setBackground({
          mode: target.mode,
          color: target.color ?? color,
        });
      }
      return await api.setBackground({ mode: target.mode });
    },
    onSuccess: (data) => {
      setError("");
      setNotice("Latar tersimpan dan langsung dipakai di semua layar.");
      setImage(null);
      setImagePreview(data.image_url);
      void queryClient.invalidateQueries({ queryKey: ["background"] });
    },
    onError: (e) =>
      setError(e instanceof Error ? e.message : "Latar gagal disimpan. Coba lagi."),
  });

  async function handleFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setError("Berkas yang dipilih bukan gambar.");
      return;
    }
    setError("");
    setNotice("");
    try {
      const payload = await fileToBackgroundImage(file);
      setImage(payload);
      setImagePreview(`data:${payload.mimeType};base64,${payload.dataBase64}`);
      setMode("gambar");
    } catch {
      setError("Gambar tidak terbaca. Coba gambar lain.");
    }
  }

  const previewStyle: CSSProperties | undefined =
    mode === "warna"
      ? solidBackgroundStyle(color)
      : mode === "gambar" && imagePreview
        ? undefined
        : { backgroundColor: "var(--bg)" };

  return (
    <main className="mx-auto w-full max-w-3xl px-4 pb-10">
      <div className="pt-6">
        <button type="button" className={smallGhostBtn} onClick={onBack}>
          ← Kembali
        </button>
        <h1 className="font-doc mt-4 text-3xl font-semibold text-[var(--text)]">
          Latar Belakang
        </h1>
        <p className="mt-2 text-base text-[var(--dim)]">
          Atur sendiri latar aplikasi ini: pakai gambar dari HP atau komputer, warna
          polos, atau latar bawaan. Pilihan tersimpan dan dipakai lagi setiap aplikasi
          dibuka.
        </p>
      </div>

      <div
        className="relative mt-6 overflow-hidden rounded-xl border border-[var(--border)]"
        style={previewStyle}
        aria-label="Pratinjau latar"
      >
        {mode === "gambar" && imagePreview ? (
          <>
            <img
              src={imagePreview}
              alt=""
              className="absolute inset-0 h-full w-full object-cover"
            />
            <div className="absolute inset-0 bg-[var(--bg)] opacity-60" aria-hidden="true" />
          </>
        ) : null}
        <div className="relative px-5 py-6">
          <p className="font-doc text-xl font-semibold text-[var(--text)]">
            Contoh tampilan
          </p>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Tulisan dan tombol tetap seperti ini di atas latar yang dipilih — gambar
            dibuat redup supaya teks tetap jelas terbaca.
          </p>
          <button type="button" className={`${primaryBtn} mt-4`} tabIndex={-1}>
            Tombol contoh
          </button>
        </div>
      </div>

      <fieldset className="mt-8">
        <legend className="text-sm font-medium text-[var(--text)]">Jenis latar</legend>
        <div className="mt-2 space-y-2">
          {(
            [
              { value: "bawaan", label: "Latar bawaan aplikasi" },
              { value: "warna", label: "Warna polos" },
              { value: "gambar", label: "Gambar sendiri" },
            ] as { value: BackgroundMode; label: string }[]
          ).map((option) => (
            <label
              key={option.value}
              className="flex items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-base text-[var(--text)]"
            >
              <input
                type="radio"
                name="background-mode"
                className="h-4 w-4 shrink-0"
                checked={mode === option.value}
                onChange={() => {
                  setMode(option.value);
                  setNotice("");
                }}
              />
              {option.label}
            </label>
          ))}
        </div>
      </fieldset>

      {mode === "warna" ? (
        <div className="mt-6">
          <p className="text-sm font-medium text-[var(--text)]">Pilih warna</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {COLOR_PRESETS.map((preset) => (
              <button
                key={preset.value}
                type="button"
                aria-label={`Warna ${preset.label}`}
                aria-pressed={color === preset.value}
                className={`h-10 w-10 rounded-full border-2 ${
                  color === preset.value
                    ? "border-[var(--accent)]"
                    : "border-[var(--border)]"
                }`}
                style={{ backgroundColor: preset.value }}
                onClick={() => {
                  setColor(preset.value);
                  setNotice("");
                }}
              />
            ))}
          </div>
          <label className="mt-4 flex items-center gap-3 text-sm font-medium text-[var(--text)]">
            Warna lain
            <input
              type="color"
              aria-label="Pilih warna latar sendiri"
              className="h-10 w-14 cursor-pointer rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1"
              value={color}
              onChange={(e) => {
                setColor(e.target.value);
                setNotice("");
              }}
            />
            <span className="font-normal text-[var(--dim)]">{color}</span>
          </label>
        </div>
      ) : null}

      {mode === "gambar" ? (
        <div className="mt-6">
          <p className="text-sm font-medium text-[var(--text)]">Gambar latar</p>
          <p className="mt-1 text-sm text-[var(--dim)]">
            {imagePreview
              ? "Gambar sudah ada. Unggah lagi hanya kalau mau menggantinya."
              : "Belum ada gambar. Unggah satu dari HP atau komputer."}
          </p>
          <label
            className={`${ghostBtn} mt-3 inline-block cursor-pointer`}
            htmlFor="background-file"
          >
            Unggah gambar
          </label>
          <input
            id="background-file"
            type="file"
            accept="image/*"
            className="sr-only"
            onChange={handleFile}
          />
        </div>
      ) : null}

      {error ? (
        <p className="mt-5 text-sm font-medium text-red-700 dark:text-red-400">{error}</p>
      ) : null}
      {notice ? (
        <p className="mt-5 text-sm font-medium text-[var(--accent)]" aria-live="polite">
          {notice}
        </p>
      ) : null}

      <div className="mt-6 flex flex-wrap gap-2">
        <button
          type="button"
          className={primaryBtn}
          disabled={save.isPending || current.isPending}
          onClick={() => save.mutate({ mode, color, image })}
        >
          {save.isPending ? "Menyimpan…" : "Simpan latar"}
        </button>
        <button
          type="button"
          className={ghostBtn}
          disabled={save.isPending}
          onClick={() => {
            setMode("bawaan");
            setNotice("");
            save.mutate({ mode: "bawaan" });
          }}
        >
          Kembali ke latar bawaan
        </button>
        <button type="button" className={ghostBtn} onClick={onBack}>
          ← Kembali
        </button>
      </div>
    </main>
  );
}

// ---------------------------------------------------------------------------
// Floating back-to-top button: appears once the page is scrolled down.
// ---------------------------------------------------------------------------

function ScrollTopButton() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const onScroll = () => setVisible(window.scrollY > 400);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  if (!visible) return null;

  return (
    <button
      type="button"
      aria-label="Kembali ke atas"
      className="fixed right-4 bottom-[max(1.25rem,env(safe-area-inset-bottom))] z-50 flex h-11 w-11 items-center justify-center rounded-full bg-[var(--accent)] text-lg font-semibold text-[var(--bg)] shadow-lg"
      onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
    >
      ↑
    </button>
  );
}

// ---------------------------------------------------------------------------

export function App() {
  const [view, setView] = useState<View>({ name: "home" });
  const background = useQuery({
    queryKey: ["background"],
    queryFn: () => api.getBackground({}),
  });
  const bg = background.data;

  const isImage = bg?.mode === "gambar" && bg.image_url != null;
  const rootStyle: CSSProperties | undefined =
    bg?.mode === "warna" && bg.color ? solidBackgroundStyle(bg.color) : undefined;
  const scrimColor =
    bg?.mode === "warna" && bg.color ? bg.color : "var(--bg)";

  return (
    <div
      className={`min-h-screen ${isImage ? "" : "bg-[var(--bg)]"}`}
      style={rootStyle}
    >
      <SafeAreaTopScrim backgroundColor={scrimColor} />
      {isImage ? (
        <div className="pointer-events-none fixed inset-0" aria-hidden="true">
          <img
            src={bg.image_url ?? ""}
            alt=""
            className="h-full w-full object-cover"
          />
          {/* Dimming veil: keeps text readable over any photo. */}
          <div className="absolute inset-0 bg-[var(--bg)] opacity-60" />
        </div>
      ) : null}
      <div className="relative">
        <div className="mx-auto flex w-full max-w-3xl items-center justify-end px-4 pt-4">
          <button
            type="button"
            className={smallGhostBtn}
            aria-current={view.name === "settings" ? "page" : undefined}
            onClick={() =>
              setView(view.name === "settings" ? { name: "home" } : { name: "settings" })
            }
          >
            Latar Belakang
          </button>
        </div>
        <ScrollTopButton />
        {view.name === "home" ? (
          <Home navigate={setView} />
        ) : view.name === "formatNew" ? (
          <FormatEditor
            onDone={() => setView({ name: "home" })}
            onCancel={() => setView({ name: "home" })}
          />
        ) : view.name === "formatEdit" ? (
          <FormatEditor
            formatId={view.id}
            onDone={() => setView({ name: "home" })}
            onCancel={() => setView({ name: "home" })}
          />
        ) : view.name === "settings" ? (
          <BackgroundSettings onBack={() => setView({ name: "home" })} />
        ) : view.name === "import" ? (
          <ImportView
            key={view.formatId}
            initialFormatId={view.formatId}
            navigate={setView}
          />
        ) : (
          <DraftEditor
            key={view.id}
            draftId={view.id}
            onBack={() => setView({ name: "home" })}
          />
        )}
      </div>
    </div>
  );
}
