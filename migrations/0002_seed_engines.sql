-- Seed search engines + all view settings (mirrors worker/src/migrations.ts v2/v5).
-- Existing installs keep their is_active choices; only metadata is refreshed.

INSERT INTO search_engines (id, name, url, icon, is_active) VALUES
  ('google',     'Google',     'https://www.google.com/search?q={query}', 'google',     1),
  ('bing',       'Bing',       'https://www.bing.com/search?q={query}',   'bing',       1),
  ('duckduckgo', 'DuckDuckGo', 'https://duckduckgo.com/?q={query}',        'duckduckgo', 1),
  ('github',     'GitHub',     'https://github.com/search?q={query}',      'github',     1)
ON CONFLICT(id) DO UPDATE SET
  name = excluded.name,
  url  = excluded.url,
  icon = excluded.icon;

-- Opt-in engines: never overwrite a user who already enabled one.
INSERT INTO search_engines (id, name, url, icon, is_active) VALUES
  ('yahoo',  'Yahoo',  'https://search.yahoo.com/search?p={query}', 'yahoo',  0),
  ('yandex', 'Yandex', 'https://yandex.com/search/?text={query}',    'yandex', 0),
  ('baidu',  'Baidu',  'https://www.baidu.com/s?wd={query}',         'baidu',  0)
ON CONFLICT(id) DO NOTHING;

INSERT INTO settings (key, value) VALUES
  ('all_view_mode', 'detail'),
  ('card_size', 'md'),
  ('site_name', 'zyes'),
  ('site_logo', ''),
  ('default_engine', 'google'),
  ('click_badge', '1')
ON CONFLICT(key) DO NOTHING;
