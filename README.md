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

- **17 İstasyon & 3D Tüneller:** 15 yer altı istasyonu, gün ışıklı Kağıthane ve Alibeyköy viyadük istasyonları ve gerçek hat kıvrımlarına uygun 3D tüneller.
- **Gerçekçi M7 Bölünmüş İşletme:** Mahmutbey–Mecidiyeköy ana hat seferleri ile Mecidiyeköy karşı peron aktarmalı Fulya–Yıldız mekik işletmesi.
- **Yürünebilir Hyundai Rotem Treni:** 4 vagonlu açık körüklü iç mekân, panoramik ön/arka camlar ve kapı üstü canlı durak ekranı (DRM LCD).
- **Anons ve Ses Sistemi:** Modüler Türkçe/İngilizce anonslar (`edge-tts`, Web Audio PA filtresi ve çakışmasız sıra kuyruğu), VVVF motor ve kapı sesleri.

## Kontroller

| Tuş | İşlev |
| --- | --- |
| `WASD` | Yürüme (`Shift` ile hızlı yürüyüş) |
| `Fare` | Etrafa bakma (Pointer Lock) |
| `ESC` | Duraklatma menüsü, hızlı istasyon geçişi ve ses ayarları |
| `M` | Sesi kapat / aç |
| `F9` | Simülasyon hızını değiştir (`1x` / `5x` / `10x`) |
| `F11` | Tam ekran aç / kapat (Electron masaüstü uygulaması) |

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

### Bağımsız Windows `.exe` Paketi (Electron)

Kurulum gerektirmeyen taşınabilir tek dosya Windows `.exe` oluşturmak için:

```bash
npm run dist:win
```

Oluşturulan taşınabilir `.exe` dosyası `release/` klasörüne kaydedilir. Derlenmiş uygulamayı paketlemeden yerel olarak Electron penceresinde çalıştırmak için `npm run electron:dev` komutunu kullanabilirsiniz.

## Not / Feragatname

Bu proje bağımsız bir hayran yapımı çalışmadır; Metro İstanbul veya İstanbul Büyükşehir Belediyesi (İBB) ile herhangi bir resmi bağlantısı yoktur.
