import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanSecrets } from '../src/core/secret-scan.mjs';
import { redactSecrets as redactWorkspace } from '../src/shared/workspace-map/redact.mjs';
import { redactAskText } from '../src/core/ask/redact.mjs';

const T = (prefix, n, ch = 'a1') => prefix + ch.repeat(Math.ceil(n / ch.length)).slice(0, n);

test('credential assignments, query credentials and connection strings are flagged; references, limits and prose are not', () => {
  for (const [s, rule] of [
    ['DB_PASSWORD=Sup3rS3cret', 'env-credential'], ['export API_KEY="abcdef123456"', 'env-credential'],
    ['PGPASSWORD=postgres psql -h db', 'env-credential'], ['AWS_SECRET_ACCESS_KEY: wJalrXUtnFEMI2K7MDENG', 'env-credential'],
    ['https://x.test/cb?access_token=abcdef123456', 'query-credential'], ['GET /blob?sig=abcdEFGH12345678', 'query-credential'],
    ['client_secret=SuperSecret123&grant_type=client_credentials', 'query-credential'],
    ['app:pw123456@tcp(db:3306)/shop', 'dsn-credentials'], ['jdbc:oracle:thin:scott/tiger99@db:1521/x', 'dsn-credentials'],
    ['aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'kv-credential'], ['password: S3cretPass99', 'kv-credential'],
    ['"client_secret": "S3cretValue123456"', 'kv-credential'], ["apiKey: 'abcd1234efgh5678ijkl'", 'kv-credential'],
    ['db_password=S3cretPass99', 'kv-credential'], [`//registry.npmjs.org/:_authToken=${['12345678', 'abcd', '1234', 'abcd', '1234567890ab'].join('-')}`, 'kv-credential'],
    ['DefaultEndpointsProtocol=https;AccountName=shop;AccountKey=Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MA==;EndpointSuffix=core.windows.net', 'kv-credential'],
    ['curl -u admin:S3cretPass99 https://api.shop.test/x', 'cli-credentials'],
    ['SECRET_KEY=django-insecure-7x9kq2m4p8w3z5', 'env-credential'], ["SECRET_KEY = 'django-insecure-7x9kq2m4p8w3z5'", 'env-credential'],
    ['SECRET_KEY_BASE=8f1d2c3b4a5e6f7a8b9c0d1e2f3a4b5c', 'env-credential'], ['JWT_SECRET_KEY=Zk3pQ9rT2vX8wY4m', 'env-credential'],
    ['secret_key: S3cretValue99', 'kv-credential'], ['secretKey: "S3cretValue99"', 'kv-credential'],
    ['"access_token": "ya29.a0AfH6SMBxyzQqRrSsTtUu1234"', 'kv-credential'],
    [`sendgrid_api_key: ${T('SG.', 22, 'aBc')}${T('.', 43, 'xYz9')}`, 'api-token'],
    ['The test DB password: `S3cretPass99`', 'kv-credential'], ['- API_KEY: `ab12cd34ef56ab12`', 'env-credential'],
    ['mysql --password=S3cretPass99 -h db', 'kv-credential'], ['deploy --api-key=abcd1234efgh5678ijkl', 'kv-credential'],
    ['go run . -password=S3cretPass99', 'kv-credential'], ['mvn flyway:migrate -Dflyway.password=S3cretPass99', 'kv-credential'],
    ['./gradlew publish -PossrhPassword=S3cretPass99', 'kv-credential'], ['DB_PASSWORD=Xy$9kLmN2pQr', 'env-credential'],
    ['postgres://app:Xy$9kLmN2pQr@db:5432/shop', 'url-credentials'], ['app:pa$$w0rd99@tcp(db:3306)/shop', 'dsn-credentials'],
    ['curl -u admin:Pa$$w0rd99 https://api.shop.test/x', 'cli-credentials'],
    ['DB_PASS=S3cretPass99', 'env-credential'], ['db_pass=S3cretPass99', 'kv-credential'], ['DB_PASSWORD_PROD=S3cretPass99', 'env-credential'],
    ['Authorization: Token 9944b09199c62bcf9418ad846dd0e4bbdfc6ee4b', 'auth-scheme'],
    ['"auth": "YWxpY2U6Z2hwX2FiY2RlZjEyMzQ1Ng=="', 'kv-credential'], ['_auth=dXNlcjpTM2NyZXRQYXNzOTk=', 'kv-credential'],
    ['BASIC_AUTH=admin:S3cretPass99', 'env-credential'],
    [`password:${' '.repeat(5)}S3cretPass99`, 'kv-credential'], [`password:${'\t'.repeat(5)}S3cretPass99`, 'kv-credential'],
    [`db.password${' '.repeat(10)}= S3cretPass99`, 'kv-credential'], [`"password":${' '.repeat(5)}"S3cretPass99"`, 'kv-credential'],
    [`api_key${' '.repeat(8)}= abcd1234efgh5678ijkl`, 'kv-credential'], [`api_key =${' '.repeat(30)}abcd1234efgh5678ijkl`, 'kv-credential'],
    [`DB_PASSWORD${' '.repeat(5)}= S3cretPass99`, 'env-credential'], [`POSTGRES_PASSWORD:${' '.repeat(6)}Xk29fjQm88a`, 'env-credential'],
    [`DB_PASSWORD${'\t'.repeat(3)}=${' '.repeat(30)}S3cretPass99`, 'env-credential'],
    [`${'A'.repeat(100)}_PASSWORD=S3cretPass99`, 'env-credential'], [`${'a'.repeat(100)}_password: S3cretPass99`, 'kv-credential'],
  ]) {
    assert.deepEqual(scanSecrets(`see ${s} there`).map((f) => f.rule), [rule], s);
    assert.ok(redactWorkspace(s) !== s || redactAskText(s) !== s, `${rule}: a redactor knows this shape`);
  }
  for (const s of [
    'TOKEN_LIMIT=200000 and MAX_TOKENS=4096', 'GITHUB_TOKEN: required by the release job', 'export GITHUB_TOKEN=$(gh auth token)',
    'DB_PASSWORD=<local password>', 'API_KEY=${API_KEY}', 'WORCA_ADO_TOKEN=xxxxxxxx', 'const API_KEY = process.env.API_KEY',
    'token=getToken() in the helper', 'the callback gets ?code=1', 'pass the `token=` flag', 'docker run -u 1000:1000 img',
    'PASSWORD_RESET_URL=https://shop.test/reset', 'postgres://***@db/x is the redacted form',
    'accessToken = session.accessToken', 'refreshToken = response.data.refreshToken', 'secret_key:"sk_test_dummy"',
    '"tokens": 4096', 'max_tokens: 4096', 'password: see the vault', 'the token: rotate monthly', 'passwordless login uses magic links',
    'secret: ${{ secrets.NPM_TOKEN }}', 'apiKey: process.env.API_KEY', "api_key: 'your-api-key-here'", 'password: ********',
    'cache_key: user123abc', 'api_key_id: 12345678', 'secretName: tls-cert-2024', 'if (token === expected) return',
    'apiKey: z.string().min(1)', 'secret = os.environ["APP_SECRET"]', 'curl -u "$GH_USER:$GH_TOKEN" https://api.github.com',
    'SECRET_KEY: required in production', 'SECRET_KEY = os.environ["SECRET_KEY"]', 'SECRET_KEY = env("DJANGO_SECRET_KEY")',
    "SECRET_KEY = config('SECRET_KEY')", 'secret_key_base: <%= ENV["SECRET_KEY_BASE"] %>', 'encryptionKey = config.encryptionKey',
    'secret_key: Rails.application.credentials.secret_key', 'signing_key: ~/.ssh/id_ed25519', 'token=process.env.GITHUB_TOKEN',
    'Authorization: Bearer YOUR_TOKEN', 'curl -u USERNAME:PASSWORD https://x.test', 'DATABASE_URL=postgres://USER:PASSWORD@HOST:5432/DB',
    'postgresql://user:password@localhost:5432/mydb', 'API_KEY=your-api-key-here', 'API_KEY=YOUR_API_KEY', 'OPENAI_API_KEY=sk-xxxx',
    'https://oauth2:$CI_JOB_TOKEN@gitlab.com/x', 'GET /api/items?token=abc&page=2', 'token=abc,page=2', '--password-file=/run/secrets/db',
    '--max-tokens=4096 --token-limit=200000', 'docker login --password-stdin', '--password=$DB_PASSWORD', '--api-key=${API_KEY}',
    '--password=<your password>', 'FIRST_PASS=complete', 'enable_auth=gate-53915106', 'auth: required', 'bypass: Abc12345678',
    'the Authorization: Token header',
    `max_tokens:${' '.repeat(10)}4096`, `GITHUB_TOKEN:${' '.repeat(6)}required by the release job`, `api_key${' '.repeat(8)}= \${API_KEY}`,
  ]) assert.deepEqual(scanSecrets(s), [], s);
  for (const s of ['RAILS_MASTER_KEY=8f1d2c3b4a5e6f7a8b9c0d1e2f3a4b5c', 'ENCRYPTION_KEY=8f1d2c3b4a5e6f7a8b9c0d1e2f3a4b5c', 'signingKey: "Zk3pQ9rT2vX8wY4m"']) {
    assert.equal(scanSecrets(s).length, 1, s);
  }
});


