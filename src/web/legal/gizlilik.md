# Gizlilik Politikası

Son güncelleme: 12 Aralık 2026

Hizmet sağlayıcı ve veri sorumlusu: Halil İbrahim Kutmur (gerçek kişi). İletişim: [iletisim@akicianlatici.com](mailto:iletisim@akicianlatici.com). Posta adresi yayımlanmaz; başvurular e-posta ile alınır.

Bu metin, Akıcı'yı kullanırken hangi verilerin işlendiğini, kimlerle paylaşıldığını ve ne kadar süre saklandığını anlatır. 6698 sayılı KVKK kapsamındaki aydınlatma için ayrıca [KVKK Aydınlatma Metni](/kvkk) sayfasına bak.

## Hangi verileri işliyoruz

- **Hesap verileri:** Google ile giriş yaptığında Clerk üzerinden hesap kimliğin ve e-posta adresin alınır. Sunucumuzda kullanıcı kaydında kimlik, e-posta, rol, hesabın oluşturulma zamanı, davet kodunu kullanıp kullanmadığın, engellenip engellenmediğin ve kabul ettiğin şartların sürümü tutulur.
- **Anlatım kayıtları:** Yazdığın metin (prompt), anlatımın başlığı, dili, sesi, görünürlüğü, durumu, üretim maliyeti ve kullanılan sağlayıcı bilgileri veritabanında saklanır. Üretilen anlatım ve ses dosyaları, ayrıca işlemin teknik olay kaydı (gizli anahtarlar ayıklanmış) depolamada tutulur.
- **Geri bildirim:** Bir anlatım için verdiğin puan, seçtiğin etiketler ve yazdığın yorum, hesabınla ilişkilendirilerek saklanır.
- **Bildirimler:** Bir anlatımı bildirirsen bildiren hesap, neden, açıklama ve durum bilgisi saklanır.
- **Teknik veriler:** Hizmetin güvenliği ve kötüye kullanımın önlenmesi için IP adresin istek hızını sınırlamak amacıyla geçici olarak bellekte kullanılır; veritabanına ve uygulamanın kendi günlüklerine yazılmaz. Bot koruması (Turnstile) doğrulamasında IP adresin Cloudflare'e iletilir. İsteklerin geçtiği Heroku yönlendirici günlüklerinde ve Cloudflare günlüklerinde IP adresin bulunabilir; bu günlükler yaklaşık 30 gün tutulur.

Galeri varsayılan olarak herkese açıktır: oluşturduğun anlatımlar herkese açık galeride görünür. Yazdığın ham metin (prompt) galeride veya başka bir yerde başkalarına gösterilmez. Yüklemeler her zaman özeldir.

## Verilerin kimlerle paylaşıldığı ve yurt dışına aktarım

Hizmeti sunmak için aşağıdaki sağlayıcılar kullanılır. Aktarılan veri, ilgili sağlayıcının hizmeti için gerekli olanla sınırlıdır.

- **Google LLC (ABD):** Yazdığın metin ve anlatım metni, anlatımı üretmek için Gemini API'ye (ücretli katman) gönderilir. Google ile giriş de Clerk üzerinden Google'ın kimlik doğrulamasını kullanır.
- **Clerk Inc. (ABD):** Kimlik doğrulama ve oturum yönetimi.
- **Cloudflare Inc. (ABD / küresel):** CDN, R2 dosya depolama, Turnstile bot koruması ve iletisim@ adresi için e-posta yönlendirme.
- **Functional Software Inc. / Sentry (ABD):** Hata izleme. Gönderilmeden önce kişisel veriler, istek içerikleri, çerezler ve IP adresi ayıklanır.
- **Salesforce / Heroku (AB bölgesi):** Uygulamanın barındırılması ve veritabanı.
- **EVREN (Türkiye):** Ses sentezi, içerik denetimi, anlatım tarzı seçimi ve yedek dil modeli.
- **Simple Analytics (AB):** Yalnızca etkinleştirildiğinde, çerezsiz ve kişisel veri toplamadan kullanım istatistiği.
- **Microsoft Azure:** Yalnızca ses sentezi yedeği yapılandırıldığında, ses üretimi için.

Bu sağlayıcıların çoğu yurt dışındadır; yani verilerin Türkiye dışına aktarılır ve oralarda ilgili ülkelerin mevzuatına ve sağlayıcıların kendi gizlilik politikalarına göre işlenir. Kabul ekranında bunu bilerek yurt dışına aktarıma açık rıza verirsin. Şartların 2026-12-v2 sürümünü kabul ettiğinde, üç onayın (şartlar ve gizlilik, yurt dışına aktarım için açık rıza, 18 yaş) hepsinin verildiği kabul tarihiyle birlikte hesabına kaydedilir. Rızanı vermezsen hizmeti kullanamazsın; kullanmayı bıraktığında hesabının silinmesini isteyebilirsin.

## Çerezler ve yerel depolama

- Clerk, oturumunu sürdürmek için zorunlu oturum çerezleri kullanır.
- Dil, tema ve ses seçimi gibi tercihlerin tarayıcının yerel depolamasında (localStorage) tutulur.
- Reklam veya izleme çerezi kullanmıyoruz. Analitik etkinse çerezsizdir.

## Saklama süreleri

- **Hesap verileri:** Hesabın silinene kadar.
- **Anlatımlar:** Sahibi silene kadar. Bir anlatımı sildiğinde ses ve görsel dosyaları ile teknik olay kaydı depolamadan silinir, kayıt galeriden ve tüm listelerden kalkar. Veritabanındaki kaydı (yazdığın metin dahil) herkese kapalı olarak ve otomatik bir silme süresi olmadan saklanır; istersen e-posta ile kalıcı silinmesini talep edebilirsin.
- **Uygulama ve erişim günlükleri:** Yaklaşık 30 gün.
- **Hata kayıtları (Sentry):** En fazla 90 gün.
- **Geri bildirim ve bildirim kayıtları:** Kötüye kullanımla mücadele için gerekli olduğu süre boyunca.

Hesabının ve ilişkili verilerinin silinmesi için iletişim adresine yaz; talebin en geç 30 gün içinde yanıtlanır.

## Haklarını nasıl kullanırsın

Verilerinle ilgili erişim, düzeltme, silme ve itiraz taleplerini [iletisim@akicianlatici.com](mailto:iletisim@akicianlatici.com) adresine e-posta ile iletebilirsin. KVKK madde 11 kapsamındaki haklarının ayrıntısı [KVKK Aydınlatma Metni](/kvkk) sayfasındadır.

## Açık kaynak

Akıcı, **AGPL-3.0** lisansı ile açık kaynak olarak yayımlanır.

## İletişim

[iletisim@akicianlatici.com](mailto:iletisim@akicianlatici.com)
