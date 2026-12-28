# Mock

Kod yazmadan sahte API adresi oluşturma ve gelen istekleri canlı izleme. Kod adı Beehive: depo, Worker ve
adreslerde bu ad geçer.

## Yapı

| Klasör | İçerik |
| --- | --- |
| `packages/engine` | Kural şeması, eşleştirme, Liquid şablonları, proxy hedef denetimi |
| `apps/mock` | `beehive-mock` Worker'ı ve endpoint başına bir Durable Object |
| `apps/panel` | `beehive-panel` Worker'ı: React arayüzü, giriş ve yönetim API'si |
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

`npm test` kural motorunun testlerini, `npm run typecheck` tip denetimini çalıştırır.
Yerel davet kodu `local-invite`.

## Giriş ve yetki

Giriş, e-postaya gelen kodla yapılır. Kullanıcıları ve oturumları Neon'un yönetilen giriş hizmeti
tutar. Endpoint açmak için bir kez davet kodu gerekir. Her endpoint tek bir kullanıcıya aittir;
sahipliği panel Worker'ı denetler, Durable Object çağırana güvenir.

## Dağıtım

`main` dalına her gönderim iki Worker'ı da Cloudflare Workers Builds ile dağıtır.
`beehive-panel` şu secret değerlerini bekler:

| Ad | İçerik |
| --- | --- |
| `CREATE_KEY` | Davet kodu |
| `SESSION_SECRET` | Oturum çerezinin imzası, rastgele ve uzun |
| `DATABASE_URL` | Neon bağlantısı, yalnızca `endpoint` ve `beta_access` tablolarına yetkili rol |

Kendi alan adında `ad.alanadi.com` biçimi için `apps/mock/wrangler.jsonc` içindeki `MOCK_DOMAIN`
doldurulur ve joker rota eklenir. `workers.dev` üzerinde adresler `/m/<ad>/` biçimindedir.

## Şablonlar

Yanıt gövdesi Liquid ile işlenir:

- `{{ request.params.id }}`, `{{ request.query.q }}`, `{{ request.json.user.name }}`
- `{{ state.hits }}`: kuralın `state` işlemleriyle değişen sayaç ve değerler
- `{{ 'name' | fake }}`: `uuid`, `name`, `city`, `email`, `int`, `bool`, `now`

## Şimdilik olmayanlar

Ekipler, faturalama, API anahtarları, OpenAPI içe aktarma ve AI ile kural üretimi.
