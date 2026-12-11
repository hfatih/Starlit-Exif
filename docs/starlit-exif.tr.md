<div align="center">
  <img src="../src/renderer/assets/starlit-exif.png" alt="Starlit Exif logosu" width="88" height="88">
  <h1>Starlit Exif</h1>
  <p><strong>Fotoğraf, video, RAW ve PDF dosyalarını paylaşmadan önce metadatayı temizle.</strong></p>
  <p>ExifCleaner tabanlı, Starlit tarafından yeniden düzenlendi. Dosyalar Windows’ta yerel olarak işlenir.</p>
  <p>
    <a href="https://github.com/hfatih/Starlit-Exif/releases/latest"><strong>Windows için indir</strong></a> ·
    <a href="#ekran-görüntüleri">Ekran görüntüleri</a> ·
    <a href="#desteklenen-biçimler">Biçimler</a> ·
    <a href="../README.md">English</a>
  </p>
  <p>
    <a href="https://github.com/hfatih/Starlit-Exif/actions/workflows/ci.yml?query=branch%3Astarlit"><img src="https://github.com/hfatih/Starlit-Exif/actions/workflows/ci.yml/badge.svg?branch=starlit" alt="CI"></a>
    <a href="https://github.com/hfatih/Starlit-Exif/actions/workflows/starlit-windows.yml?query=branch%3Astarlit"><img src="https://github.com/hfatih/Starlit-Exif/actions/workflows/starlit-windows.yml/badge.svg?branch=starlit" alt="Windows paket testleri"></a>
    <a href="https://github.com/hfatih/Starlit-Exif/actions/workflows/starlit-hdr.yml?query=branch%3Astarlit"><img src="https://github.com/hfatih/Starlit-Exif/actions/workflows/starlit-hdr.yml/badge.svg?branch=starlit" alt="Apple HDR testleri"></a>
  </p>
</div>

## Ekran görüntüleri

![Starlit Exif’in koyu temada birden çok dosyanın önce ve sonra metadata sayılarını gösteren Windows ekranı](images/starlit-exif-batch.png)

*Örnek görsel, video ve belgeler işlendi. Her satırda temizleme öncesi ve sonrası metadata sayıları yer alıyor.*

<details>
<summary>Başlangıç ekranını ve fotoğrafın metadata ayrıntısını göster</summary>

![Starlit Exif’in koyu temada dosya ve klasör seçme düğmelerini gösteren başlangıç ekranı](images/starlit-exif-home.png)

*Başlamak için dosyalarını pencereye bırakabilir ya da bir klasör seçebilirsin.*

![Starlit Exif’in açık temada bir fotoğraftan kaldırılan konum ve yazar verilerini gösteren ayrıntı ekranı](images/starlit-exif-details.png)

*Tamamlanan satırı açarak kaldırılan ve kalan alanları inceleyebilirsin.*

</details>

## İndir

| Windows x64 dosyası | Kullanım |
| --- | --- |
| **Kurulum EXE** | Uygulamayı Windows’a eklemek için kurulum dosyasını çalıştır. |
| **Taşınabilir EXE** | Uygulamayı doğrudan aç. |
| `SHA256SUMS.txt` | İndirdiğin EXE’nin SHA‑256 değerini yayımlanan değerle karşılaştır. |

Her iki paket de imzasızdır. [Güncel sürüm ve indirmeler](https://github.com/hfatih/Starlit-Exif/releases/latest) · [Sürüm geçmişi](https://github.com/hfatih/Starlit-Exif/releases)

## Hızlı başlangıç

1. Dosya veya klasörleri pencereye bırak ya da **Dosya seç** ve **Klasör seç** düğmelerini kullan.
2. **Kopya olarak kaydet** açıkken özgün dosya korunur ve temizlenen kopya aynı klasöre yazılır. Örneğin `kamera.jpg` dosyasının kopyası `kamera_cleaned.jpg` olur.
3. Tamamlanan dosyanın satırını açarak sonucu incele. Klasör simgesiyle çıktının konumunu aç.

Ayarlardan yön, renk profili, çözünürlük ve dosya zamanlarının korunmasını seçebilirsin. Seçenekler dosya biçimine göre uygulanır.

### Çıktıyı bul ve incele

- **Kopyaya yazılan** temiz dosya, özgün dosyanın yanındadır. `_cleaned` adlı çıktı zaten varsa uygulama `_cleaned_2` gibi numaralı bir ad kullanır.
- **Sonra sütununda sıfırdan büyük bir sayı** varsa renk profili, yön veya biçim için gerekli başka alanlar korunmuş olabilir. Kalan alanları satırı açarak görebilirsin.
- **Başarısız bir kontrolün** nedeni dosyanın ayrıntısında görünür.

## Desteklenen biçimler

| Dosyalar | Temizlik kapsamı |
| --- | --- |
| **JPEG, PNG, WebP, GIF** | Desteklenen görüntü metadatası temizlenir. Koruma ayarları biçime göre uygulanır. |
| **TIFF, HEIC, HEIF, AVIF** | Algılanan TIFF sayfaları temizlenir. Desteklenen iPhone HDR HEIC düzenlerinde kazanç haritası, HDR değerleri, yön ve renk profili korunur. |
| **MP4, MOV, M4V, 3GP, M4A** | Kapsayıcı etiketleri temizlenir ve QuickTime oluşturma ve değiştirme zamanları sıfırlanır. |
| **AVI, WMV, MKV, WebM** | Desteklenen kapsayıcı alanları temizlenir. MKV ve WebM’de gömülü altyazı ve zaman kodları da gerçek dosyalarla doğrulandı. |
| **FLV, MPG, MPEG, TS, MTS, M2TS** | Tanınan açıklama alanları ve AVCHD kamera metadatası temizlenir. MPEG ve TS testleri DVD ve DVB altyazılarını kapsar. |
| **Kamera RAW** | CR2, CR3, DNG, RW2 ve Fujifilm X‑T4 RAF gerçek örneklerle test edildi. RAF’ta ayrı kopya oluşturulur ve sensör verisi doğrulanır. |
| **PDF** | Belge metadatası yeniden yazılır. Belge yapısı ve sayfa sayısı kontrol edilir. |

Bazı RAW üretici notları, doğrudan medya akışına gömülü bilgiler ve görüntüye işlenmiş yazılar kalabilir. PDF temizliği imzalı, şifreli ve ek dosya içeren belgeleri kapsamaz. [Biçim testleri ve sınırlar](starlit-format-testing.md)

## Doğrulama ve kaynak kodu

Gerçek dosya testleri çözülmüş ses ve görüntüyü, altyazı paketlerini ve zamanlarını, fotoğraf piksellerini ve RAW sensör verisini karşılaştırır. Apple Core Image testi gerçek iPhone HEIC örneklerinin HDR parlaklık payını ölçer. [Test matrisi](starlit-format-testing.md) · [GitHub Actions](https://github.com/hfatih/Starlit-Exif/actions)

Derleme adımları İngilizce README’de. `starlit` dalı Starlit sürümlerini içerir. `master` dalı ExifCleaner’ı izler. [Kaynak koddan derleme](../README.md#build-from-source)

## Lisans ve kaynaklar

Starlit Exif, [Starlit DeskExif](https://github.com/hfatih/Starlit-DeskExif) projesini sürdürür ve szTheory ile ExifCleaner katkıcılarının çalışmasını temel alır. Proje [MIT lisansı](../LICENSE) ile dağıtılır. ExifTool, ExifCleaner’ın yerel motoru, Electron ve qpdf kendi lisanslarına tabidir. [Upstream ExifCleaner](https://github.com/sztheory/exifcleaner)
