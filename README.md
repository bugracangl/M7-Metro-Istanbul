# M7 Yıldız – Mahmutbey Metro Simülatörü

Three.js, TypeScript ve Vite ile geliştirilmiş, İstanbul M7 (Yıldız – Mahmutbey) sürücüsüz metro hattını birinci şahıs yolcu gözünden deneyimlemeye odaklanan 3D tarayıcı ve masaüstü simülasyonudur. İstasyon turnikelerinden perona inip trene binebilir, vagonlar arasında yürüyerek hattın tamamında yolculuk yapabilirsiniz.

## Ekran Görüntüleri

![Kazım Karabekir İstasyonu Peron Görünümü](docs/screenshots/kazim-karabekir-peron.png)
*Kazım Karabekir yer altı istasyonu, yönlendirme tabelaları ve peron ayırıcı kapı sistemi (PAKS).*

![Alibeyköy Viyadük İstasyonu ve M7 Treni](docs/screenshots/alibeykoy-viyaduk.png)
*Gün ışığı altındaki Alibeyköy viyadük istasyonuna yaklaşan 4 vagonlu Hyundai Rotem M7 treni.*

![M7 Tren İçi Canlı Durak Ekranı](docs/screenshots/tren-ici-ekran.png)
*Tren içi görünüm ve kapı üstü canlı durak ekranı (DRM LCD).*

## Öne Çıkan Özellikler

- ** M7 İstanbul Metrosu (MECİDİYEKÖYDEN ÖNCE AÇILDI 🥳🥳) **

## Kontroller

| Tuş | İşlev |
| --- | --- |
| `WASD` | Yürüme (`Shift` ile hızlı yürüyüş) |
| `Fare` | Etrafa bakma (Pointer Lock) |
| `ESC` | Duraklatma menüsü, hızlı istasyon geçişi ve ses ayarları |
| `M` | Sesi kapat / aç |
| `F9` | Simülasyon hızını değiştir (`1x` / `5x` / `10x`) |
| `F11` | Tam ekran aç / kapat (Electron masaüstü uygulaması) |
| `F3` | Bilgi / Telemetri panelini (HUD ve FPS) aç / kapat |

## Kurulum ve Çalıştırma

Node.js kurulu olduğundan emin olduktan sonra bağımlılıkları yükleyin:

```bash
npm install
```

### Geliştirme Sunucusu

```bash
npm run dev
```

### Üretim Derlemesi ve Önizleme

```bash
npm run build && npm run preview
```

### Windows `.exe` Paketi (Electron)

Release kısmına eklendi.
