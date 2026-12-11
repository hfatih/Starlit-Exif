# Starlit Exif

Windows x64 üzerinde çalışan çevrimdışı metadata temizleyici. Taşınabilir uygulamayı ya da kurulum paketini GitHub’dan al. [İndir](https://github.com/hfatih/Starlit-Exif/releases/latest)

1. Dosya veya klasörleri pencereye bırak ya da dosya seçiciyi kullan.
2. **Kopya olarak kaydet** seçeneği ilk açılışta etkindir. Temiz dosyalar aynı klasörde `_cleaned` ekiyle oluşur.
3. Sonucu seçerek alanları ve varsa işlem hatasını incele.

MP4, MOV, M4V, 3GP, AVI ve WMV’de video ve ses, JPEG, PNG, WebP, GIF, TIFF, HEIC, HEIF ve AVIF’te görüntü verisi korunur. Kapsanan kamera RAW örnekleri CR2, CR3, DNG, RW2 ve Fujifilm X-T4 RAF’dir. Bazı üretici RAW etiketleri kalabilir. iPhone HEIC HDR kazanç haritasını, parlaklık alanlarını, yönü ve renk profilini korur. Doğrulanamayan düzenler reddedilir. PDF’de belge metadatası yeniden yazılır. [Doğrulama ve biçim ayrıntıları](starlit-format-testing.md)

MKV ve WebM’de kapsayıcı etiketleri, başlıklar ve oluşturma tarihi temizlenir. Ses, görüntü ve altyazı paketleri zaman kodlarıyla korunur. Parça dili, altyazı seçim bayrakları, bölüm zamanları ve gömülü yazı tipleri korunur.

FLV’de açıklayıcı AMF ve XMP alanları, MPG/MPEG’de program akışındaki telif açıklamaları ve dolgu, TS/MTS/M2TS’te tanınan DVB servis ve yayın açıklamaları temizlenir. 192 baytlık AVCHD’de tanınan MDPM kamera blokları da kaldırılır. MPEG video kodlama verisi, ses ve altyazı paketleri korunur. Sonuç, desteklenen metadata alanlarıyla sınırlıdır.

Starlit Exif, MIT lisanslı ExifCleaner’ın GitHub fork’udur. Upstream sürüm değişikliklerine GitHub’dan ulaşılabilir. [Upstream sürümleri](https://github.com/szTheory/exifcleaner/releases)
