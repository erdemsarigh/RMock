# Mock

Kod yazmadan sahte API adresi oluşturma ve gelen istekleri canlı izleme. Kod adı Beehive: depo, Worker ve
adreslerde bu ad geçer.

## Yapı

| Klasör | İçerik |
| --- | --- |
| `packages/engine` | Kural şeması, eşleştirme, Liquid şablonları, proxy hedef denetimi |
| `packages/openapi` | OpenAPI 3 ve Swagger 2 belgesinden kural üretimi, tarayıcıda çalışır |
| `packages/tunnel` | Tünelin iki ucunun ortak mesaj biçimi ve token biçimi |
| `apps/cli` | Yerel tünel aracı; panel tek dosya olarak `/mock-tunnel.mjs` adresinde sunar |
| `apps/mock` | `beehive-mock` Worker'ı ve endpoint başına bir Durable Object |
| `apps/panel` | `beehive-panel` Worker'ı: React arayüzü, giriş, yönetim API'si ve tanıtım sayfası |
| `apps/panel/migrations` | Neon tabloları, sırayla ve elle uygulanır |

Mock trafiği ve panel ayrı adreslerde çalışır, böylece mock içeriği panelin verilerine erişemez.

## Yerelde çalıştırma

```sh
npm install
cp apps/panel/.dev.vars.example apps/panel/.dev.vars
npm run dev:neon    # Neon'un yerel yedeği; giriş kodu her zaman 123456
npm run dev:mock    # http://localhost:8788, ayrı terminalde
npm run dev:panel   # http://localhost:8787, ayrı terminalde
npm run e2e
```

`npm test` kural motorunun, OpenAPI aktarımının, tünel mesajlarının ve HAR dosyasının testlerini, `npm run typecheck` tip denetimini çalıştırır.
Yerel davet kodu `local-invite`.

## Giriş ve yetki

Giriş Google, GitHub veya e-postaya gelen kodla yapılır. Kullanıcıları ve oturumları Neon'un yönetilen giriş hizmeti
tutar. Endpoint açmak için bir kez davet kodu gerekir. Her endpoint tek bir kullanıcıya aittir;
sahipliği panel Worker'ı denetler, Durable Object çağırana güvenir.

Google ve GitHub'ın Client ID ve Client Secret değerleri Neon'da, Settings > Auth altında durur; bu depoda veya
Worker'da yer almaz. Sağlayıcıya kaydedilecek dönüş adresi `<NEON_AUTH_URL>/callback/google` ve
`<NEON_AUTH_URL>/callback/github` biçimindedir. E-postası doğrulanmamış bir hesapla giriş kabul edilmez.

## Dağıtım

`main` dalına her gönderim iki Worker'ı da Cloudflare Workers Builds ile dağıtır.
Panelin adresi https://app.intercede.tech. Bu alan adı `beehive-panel` Worker'ına Cloudflare panelinden bağlıdır
(Workers, Domains), dağıtım ayarlarında yer almaz. Adres değişirse Neon Auth'un güvenilen alan adlarına da eklenir.
Tanıtım sayfası https://www.intercede.tech adresindedir (`apps/panel/landing.html`). Aynı `beehive-panel` Worker'ı bu alan
adında yalnızca sayfayı sunar, panel ve API orada açılmaz. `intercede.tech` buraya yönlenir (`apps/panel/worker/site.ts`). Yerelde
http://localhost:8787/landing adresinde görünür. Sayfa İngilizcedir. Sayfadaki sınırlar aşağıdaki tabloyla aynı tutulmalıdır.
`intercede.tech` adreslerine gelen e-postaları Cloudflare Email Routing iletir (Email, Email Routing). Davet talepleri `info@intercede.tech` adresine gelir.
Mock adresleri https://mock.intercede.tech/m/<ad>/ biçimindedir ve `beehive-mock` Worker'ına aynı yoldan bağlıdır. Panelle aynı
adreste olmamalıdır, yoksa bir mock yanıtı panelin oturum çerezini değiştirebilir. Eski `mock.8ap.io`, `mocksrv.8ap.io` ve `workers.dev` adresleri de çalışır.
`8ap.io` altındaki diğer kayıtlar başka uygulamalara aittir.

`beehive-panel` şu secret değerlerini bekler:

| Ad | İçerik |
| --- | --- |
| `CREATE_KEY` | Davet kodu |
| `SESSION_SECRET` | Oturum çerezinin imzası, rastgele ve uzun |
| `DATABASE_URL` | Neon bağlantısı, yalnızca `migrations` içindeki tablolara yetkili rol |

Kendi alan adında `ad.alanadi.com` biçimi için `apps/mock/wrangler.jsonc` içindeki `MOCK_DOMAIN`
doldurulur ve joker rota eklenir. Boşken adresler `/m/<ad>/` biçimindedir.

## Yerel tünel

Hiçbir kurala uymayan istekleri geliştiricinin bilgisayarındaki servise iletir. Panelde endpoint sayfasından açılır:

```sh
curl -O https://app.intercede.tech/mock-tunnel.mjs
node mock-tunnel.mjs --port 3000 --token <token>
```

Yerelde denerken `--server http://localhost:8787` eklenir. Token `MOCK_TUNNEL_TOKEN` değişkeninden de okunur.

- Sıra: kural, bağlı tünel, yedek adres. Tünel açık ama bağlı değilse ve yedek adres yoksa yanıt `502` olur.
- Token endpoint adını taşır, Durable Object yalnızca özetini saklar. Yenilemek eski token'ı ve açık tüneli keser.
- CLI panel adresine bağlanır, isteği yalnızca komutta verilen host ve porta gönderir. Endpoint başına tek tünel çalışır; yeni bağlanan eskisinin yerini alır.
- Yanıtlar diğer mock yanıtlarıyla aynı kurala uyar: HTML düz metin olur, çerezler silinir. SSE ve WebSocket geçişi yoktur.

## HTTP hata ayıklama

- **Gerçek API'yi izleme:** Panelin üstündeki kart, kurala uymayan istekleri gerçek API'ye iletir. Eklenen gecikme API'nin
  kendi süresinin üstüne biner. İletme kurallarının da kendi gecikmesi olabilir.
- **Kayıt:** Yanıt başlıkları gerçek API'nin gönderdiği gibi saklanır. Güvenlik için yanıtta yapılan değişiklikler
  (silinen çerez, düz metne çevrilen HTML) ayrıca yazılır. Yetki ve çerez başlıkları gizlenir, gövdeler gizlenmez.
- **Arama ve HAR:** Filtre Durable Object içinde çalışır. HAR dosyasını tarayıcı üretir, dosya başına en fazla 1.000 istek.
- **Temizlik:** Süresi dolan kayıtları nesnenin günlük alarmı siler, bu yüzden bir kayıt en fazla bir gün geç silinebilir.
- **Yankı:** `https://mock.intercede.tech/echo` gelen isteği JSON olarak döndürür. Giriş istemez, hiçbir yere kaydedilmez.

## Şablonlar

Yanıt gövdesi Liquid ile işlenir:

- `{{ request.params.id }}`, `{{ request.query.q }}`, `{{ request.json.user.name }}`
- `{{ state.hits }}`: kuralın `state` işlemleriyle değişen sayaç ve değerler
- `{{ 'name' | fake }}`: `uuid`, `name`, `city`, `email`, `int`, `bool`, `now`

## Sınırlar

| Sınır | Değer | Yeri |
| --- | --- | --- |
| Endpoint başına günlük istek (UTC) | 10.000 | `DAILY_REQUESTS`, `apps/mock/wrangler.jsonc` |
| Endpoint başına dakikalık istek | 3.000 | `apps/mock/src/endpoint.ts` |
| Kullanıcı başına endpoint | 20 | `apps/panel/worker/index.ts` |
| Endpoint başına kural | 500 | `packages/engine/src/plain.ts` |
| İstek geçmişi | 15 gün veya son 5.000 istek | `apps/mock/src/endpoint.ts` |
| Kayıtta gövde başına | ilk 64.000 bayt | `apps/mock/src/index.ts` |
| Gerçek API'nin yanıt süresi ve boyutu | 30 saniye, 5 MB | `apps/mock/src/index.ts` |
| Yankı adresinde IP başına dakikalık istek | 60 | `ECHO_LIMIT`, `apps/mock/wrangler.jsonc` |
| Tünelde eşzamanlı istek | 8 | `apps/mock/src/endpoint.ts` |
| Tünelde yanıt süresi ve boyutu | 30 saniye, 5 MB | `packages/tunnel/src/index.ts` |

## Şimdilik olmayanlar

Ekipler, faturalama, API anahtarları, şikâyet formu.
