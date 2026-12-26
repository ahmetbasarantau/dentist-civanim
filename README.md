# Dental Shift (`dentist-civanim`)

Diş hekimliği öğrencileri için GitHub Pages üzerinde çalışan, **gerçek klinik 3D optik taramalı** ve **oyulabilir 3D kaviteli** poliklinik nöbeti oyunu (Stajyer + Arcade · Tablet Yatay birincil, Telefon Dikey uyumlu).

- **Canlı Oyun:** https://ahmetbasarantau.github.io/dentist-civanim/
- **Kaynak Kod:** https://github.com/ahmetbasarantau/dentist-civanim

## Özellikler
- **Gerçek Klinik 3D Ağız Taraması (`0.48 MB` Draco GLB):** Ayrı `UpperJaw` / `LowerJaw`, pürüzsüz ıslak porselen mine (`clearcoat: 0.95`), mercan-pembe nemli dişeti, doğal yatık dil ve mat yumuşak damak kubbesi.
- **Gerçek 3D Kavite Oyma (`48×48` konformal yama + `256px` bilinear PBR):** Elmas fissür vs çelik rond, 5 katmanlı derinlik geçişi (Mine → Enfekte Çürük → Etkilenmiş Dentin → Sağlıklı Dentin → Pulpa), canlı **Çürük Boyası (magenta)**, **MTA Direkt Kuafaj**, **Asit-Bond / Kompozit A2 / Mavi LED / Artikülasyon Kağıdı** ve **Endodonti K-File + Apex Locator**.
- **18 Beer-Lambert Periapikal Röntgen** + **Prosedürel Web Audio Klinik Sesler** + **Tuzak Vakalar** (Kontrolsüz hipertansiyon, IANB zorunluluğu, sağlam diş/yansıyan ağrı) + tarih tohumlu **Günün Nöbeti**.

## Yerel Çalıştırma
```bash
npm install
npm run dev
```

## Yayınlama (GitHub Pages)
Depoda `.github/workflows/deploy.yml` hazırdır. **Settings → Pages → Source: GitHub Actions** seçili olduğunda `main` dalına yapılan her push otomatik olarak derlenip yayınlanır.

## Açık Kaynak Atıfları
Detaylar için [CREDITS.md](./CREDITS.md) dosyasına bakın (`Full mouth wax-up` — Beomjin Kim, `CC-BY-4.0`).
