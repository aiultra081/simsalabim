# Simsalabim

Aplikasi Litmas (Penelitian Kemasyarakatan) untuk Pembimbing Kemasyarakatan.

Alurnya: **pilih format → ketik inti kalimat per poin → kirim → hasil .docx di Google Drive.**

- Guru memilih format Litmas dari database format yang dibuat sendiri di aplikasi
  (20 format: Litmas PB Format Integrasi + format A–S dari Surat Edaran Penguatan
  Tata Kelola Litmas).
- Tiap poin diisi dengan inti kalimat singkat, urutan bebas. Draf bisa diedit dan
  dikirim ulang — kirim ulang menimpa berkas yang sama di Drive.
- Setelah dikirim, draf berstatus `siap`. Tombol **Proses sekarang** meminta asisten
  memparafrasekan isian menjadi kalimat narasi (standar humanizer-narasi, ejaan baku
  KBBI), membangun berkas `.docx` (`Litmas {Program} - {Nama Klien}.docx`), dan
  mengunggahnya ke folder Drive sesuai programnya.

## Teknologi

- TypeScript space (Muse): client React 19 + Tailwind, server actions Bun,
  database SQLite via Drizzle (migrasi di `drizzle/`).
- `bun run typecheck` dan `bun run build` untuk memeriksa dan membangun.

## Catatan

- Dependensi `@hatch/space-sdk` di `package.json` menunjuk ke berkas lokal runtime
  Muse (`file:/opt/hatch/skills/spaces/ts-runtime/dist/space-sdk.tgz`) — kode ini
  berjalan di dalam Muse, bukan sebagai aplikasi web mandiri.
- Langkah parafrase dan unggah ke Drive dilakukan oleh asisten (bukan oleh kode
  aplikasi); aplikasi hanya mencatat status draf dan tautan Drive hasilnya.
- Repository ini hanya berisi kode sumber. Data draf dan format tinggal di database
  aplikasi, bukan di sini — tidak ada data klien di repository ini.
