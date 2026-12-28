# Beehive

Kod yazmadan sahte API adresi oluşturma ve gelen istekleri canlı izleme. Bu depo teknik deneme aşamasındadır.

## Yapı

| Klasör | İçerik |
| --- | --- |
| `packages/engine` | Kural şeması, eşleştirme, Liquid şablonları, proxy hedef denetimi |
| `apps/mock` | `beehive-mock` Worker'ı ve endpoint başına bir Durable Object |
| `apps/panel` | `beehive-panel` Worker'ı: React arayüzü ve yönetim API'si |

Mock trafiği ve panel ayrı adreslerde çalışır, böylece mock içeriği panelin verilerine erişemez.

## Yerelde çalıştırma

```sh
npm install
echo 'CREATE_KEY=local-dev-key' > apps/panel/.dev.vars
npm run dev:mock    # http://localhost:8788
npm run dev:panel   # http://localhost:8787, ayrı terminalde
CREATE_KEY=local-dev-key npm run e2e
```

`npm test` kural motorunun testlerini, `npm run typecheck` tip denetimini çalıştırır.

## Dağıtım

`beehive-mock` önce dağıtılmalıdır, çünkü panel onun Durable Object'ine bağlanır.

```sh
npm run deploy
npx wrangler secret put CREATE_KEY -c apps/panel/wrangler.jsonc
```

`CREATE_KEY` olmadan yeni endpoint oluşturulamaz. `MOCK_URL` panelde gösterilen adrestir.
Kendi alan adında `ad.alanadi.com` biçimi için `apps/mock/wrangler.jsonc` içindeki `MOCK_DOMAIN`
doldurulur ve joker rota eklenir. `workers.dev` üzerinde adresler `/m/<ad>/` biçimindedir.

## Şablonlar

Yanıt gövdesi Liquid ile işlenir:

- `{{ request.params.id }}`, `{{ request.query.q }}`, `{{ request.json.user.name }}`
- `{{ state.hits }}`: kuralın `state` işlemleriyle değişen sayaç ve değerler
- `{{ 'name' | fake }}`: `uuid`, `name`, `city`, `email`, `int`, `bool`, `now`

## Şimdilik olmayanlar

Kullanıcı hesapları, ekipler, faturalama, OpenAPI içe aktarma ve AI ile kural üretimi.
