# PromptCam

Teleprompter PWA yang merakam video kamera dan audio mikrofon pada telefon. Ia percuma, tidak memerlukan log masuk, dan semua data kekal pada peranti.
Aplikasi ini ialah HTML/CSS/JavaScript statik (ES modules) tanpa langkah build, tanpa backend dan tanpa kebergantungan runtime.

## Ciri utama
- **Script Library & Editor:** cipta, sunting, namakan semula, duplikasi, padam dan cari skrip (tajuk + isi penuh). Kategori adalah pilihan. Editor ada autosave ke IndexedDB, Paste, Select all, Undo/Redo, kiraan perkataan dan anggaran tempoh. Tiada had panjang skrip; ujian dibuat dengan 200 ribu perkataan.
- **Studio:** kamera depan dan potret 9:16 sebagai lalai. Kamera belakang dan landskap 16:9 boleh dipilih. Kualiti Auto/HD/Full HD, 30/60 FPS jika kamera menyokongnya, dan pilihan kamera serta mikrofon fizikal.
- **Framing jujur:** pratonton memaparkan crop tengah yang sama dengan fail eksport (`object-fit: cover` = crop kanvas). Resolusi kamera dan resolusi eksport dipaparkan. Notis muncul apabila crop menyempitkan sudut pandangan atau apabila imej diskala naik.
- **Rakaman:** guna MediaRecorder dengan pengesanan format (MP4 diutamakan, WebM sebagai sandaran). Ada kiraan undur 3/5/10 s, Pause/Resume, pemasa dan pemulihan rakaman terganggu (chunk 1 s disimpan ke IndexedDB). Selepas rakaman: Share / Save (iPhone: *Save Video*), Download dan Retake.
- **Teks teleprompter hanya pada skrin.** Ia tidak pernah dilukis ke dalam fail video. Kedudukan, saiz, warna, kelegapan dan garis panduan membaca boleh dilaraskan dan diseret. Show/Hide text juga tersedia.
- **Scroll:** auto dengan `requestAnimationFrame`, dengan kiraan undur, kelajuan yang disimpan, leret manual dan rendering maya (hanya blok yang kelihatan berada dalam DOM).
- **Voice Following:** guna Web Speech API (en-US / ms-MY), dengan persetujuan privasi dan penjajaran kabur. Kedudukan boleh dibetulkan secara manual. Jika ciri ini gagal, aplikasi beralih ke auto-scroll.
- **Tiga mirror bebas:** pratonton kamera, video disimpan (diproses melalui kanvas, audio dikekalkan) dan skrip.
- **PWA:** manifest, ikon (termasuk maskable dan Apple Touch), dan operasi offline selepas lawatan pertama. Kemas kini dibuat dengan selamat: kemas kini tidak dipasang semasa rakaman dan IndexedDB tidak disentuh. Respons navigasi yang melalui redirect tidak dihidangkan (kes Safari).

## Jalankan secara tempatan
```bash
node tests/server.js 8080        # http://localhost:8080/
```
Kamera memerlukan *secure context*: `localhost` atau HTTPS.

## Deploy (mana-mana host statik HTTPS)
1. Naikkan versi pada **setiap** deployment, supaya service worker memuat turun fail baharu:
   ```bash
   scripts/bump-version.sh 1.0.1
   ```
2. Bina folder sedia-hos:
   ```bash
   scripts/build-dist.sh            # -> dist/site/ dan dist/promptcam-site.zip
   ```
3. Hos kandungan `dist/site/`:
   - **Netlify Drop:** seret folder `dist/site` ke https://app.netlify.com/drop
   - **GitHub Pages:** push isi `dist/site` ke repo, kemudian Settings › Pages. Subdirektori seperti `/promptcam/` berfungsi kerana semua laluan adalah relatif.
   - **Cloudflare Pages / Vercel:** projek statik, tanpa arahan build, output directory `dist/site`.

Tiada header khas diperlukan. Jika host melencongkan `/index.html` ke `/`, perkara itu sudah ditangani.

### Pasang pada iPhone
Buka URL HTTPS dalam Safari, tekan **Share**, kemudian **Add to Home Screen**. Pada Android/Chrome, gunakan butang **Pasang** di Dashboard atau menu ⋮ › *Install app*.

## Ujian
```bash
npm test          # node tests/e2e.js  (memerlukan Playwright + Chromium, ffmpeg/ffprobe)
```
`tests/e2e.js` menjalankan 24 ujian pelayar. Kamera stub (`tests/stubs.js`) menghasilkan kecerunan warna yang diketahui. Fail eksport kemudian disemak dengan ffprobe/ffmpeg untuk dimensi, audio, framing (warna tepi kiri/kanan dibandingkan dengan tangkapan pratonton), mirror dan ketiadaan teks teleprompter. Satu ujian juga menggunakan kamera/mikrofon palsu terbina Chromium tanpa stub.

## Struktur
```
index.html, manifest.webmanifest, sw.js, css/app.css, icons/
js/app.js          router, kemas kini SW, boot
js/camera.js       getUserMedia: percubaan serentak, timeout, fallback, lepas stream
js/recorder.js     pelan framing, compositor kanvas (crop/mirror), MediaRecorder
js/prompter.js     renderer maya + enjin scroll (rAF, leret)
js/voice.js        Web Speech API;  js/text.js  model blok + pemadan suara
js/store.js/db.js  IndexedDB (skrip, rakaman, chunk);  js/settings.js  pilihan
js/screens/*       Dashboard, Library, Editor, Studio, Recording Preview, Settings
tests/             server.js, stubs.js, e2e.js
```

## Privasi
Tiada akaun, analitik atau muat naik. Skrip dan rakaman disimpan dalam storan pelayar pada peranti. Voice Following menggunakan enjin pengecaman pelayar, dan audio suara mungkin diproses oleh Google (Chrome) atau Apple (Safari). Pengguna diminta persetujuan sebelum ciri ini diaktifkan.
