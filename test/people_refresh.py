"""Com Playwright e Chromium, execute python test/people_refresh.py URL_DO_SERVIDOR_LOCAL."""
import shutil
import sys
from playwright.sync_api import sync_playwright


def check(browser, url, width):
    page = browser.new_page(viewport=dict(width=width, height=900))
    page.set_default_timeout(5000)
    page.route('**/api/admin/status*', lambda r: r.fulfill(json=dict(enabled=True, logged=True, readonly=[])))
    page.route('**/api/people/**', lambda r: r.fulfill(json={}))
    page.goto(url)
    page.wait_for_function('Admin.logged')
    page.evaluate("""() => {
      const answered = new Set();
      window.resetTest = () => answered.clear();
      window.clicks = [];
      window.loads = 0;
      const original = window.fetch;
      window.fetch = async (url, opts) => {
        if (url.startsWith('/api/people/answer')) {
          const {tag} = JSON.parse(opts.body);
          clicks.push(tag);
          if (tag === 'Bia' && window.simulateFailure) {
            await new Promise(resolve => { window.failSave = resolve; });
            return Response.json({error:'Falha simulada'}, {status:503});
          }
          answered.add(tag);
          return Response.json({ok:true});
        }
        if (url.startsWith('/api/people/overview')) {
          const questions = ['Ana', 'Bia'].filter(t => !answered.has(t)).map(tag => ({
            kind:'who', tag, path:tag+'.mp4', name:tag+'.mp4', reason:'teste',
            options:[{faces:[tag], all:[tag]}]
          }));
          if (++loads === 2) await new Promise(resolve => { window.releaseOld = resolve; });
          return Response.json({qd:{questions,total:questions.length}, sg:[], cl:[], persons:[],
            st:{workers:[],videos:2,analyzed:2,excluded:[]}});
        }
        return original(url, opts);
      };
      People.show();
    }""")
    cards = page.locator('.pp-q:not(.pp-gone)')
    cards.filter(has_text='Ana').locator('.pp-q-opt').click()
    page.wait_for_function('!!window.releaseOld')
    cards.filter(has_text='Bia').locator('.pp-q-opt').click()
    page.wait_for_function('clicks.length === 2')
    page.evaluate("""() => {
      window.reappeared = false;
      new MutationObserver(() => {
        if (document.querySelector('.pp-q:not(.pp-gone)')) window.reappeared = true;
      }).observe(document.body, {childList:true, subtree:true});
      releaseOld();
    }""")
    page.locator('.pp-q').first.wait_for(state='detached')
    assert not page.evaluate('reappeared'), f'Cartão confirmado voltou em {width}px'
    assert page.evaluate('clicks') == ['Ana', 'Bia']
    # Uma nova consulta encontra os cartões de teste novamente. Desta vez um POST falha.
    page.evaluate("""() => {
      window.simulateFailure = true;
      window.resetTest();
      People.show();
    }""")
    cards.filter(has_text='Ana').locator('.pp-q-opt').click()
    cards.filter(has_text='Bia').locator('.pp-q-opt').click()
    page.wait_for_function('!!window.failSave')
    before = page.evaluate('loads')
    page.wait_for_timeout(1100)
    assert page.evaluate('loads') == before
    page.evaluate('failSave()')
    cards.filter(has_text='Bia').wait_for(state='visible')
    page.wait_for_function('(n) => loads > n', arg=before)
    assert cards.filter(has_text='Ana').count() == 0
    page.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=shutil.which('chromium'))
        for width in (390, 1240):
            check(browser, sys.argv[1], width)
            print(width, 'OK')
