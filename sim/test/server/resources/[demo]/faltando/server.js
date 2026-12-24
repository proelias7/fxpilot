exports('js', async (done) => {
  await exports.oxmysql.insert_async('INSERT INTO do_js (n, nome) VALUES (?, ?)', [7, 'a'])
  done(await exports.oxmysql.query_async('SELECT n, nome FROM do_js'))
})
