"""Optional Chromium QA; requires Playwright and locally installed chromium."""
from pathlib import Path
import subprocess, os, re, json, sys
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parents[1]
p=subprocess.Popen(['node','reliability/server.mjs'],cwd=root,env={**os.environ,'PORT':'0'},stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
try:
    url=re.search(r'http://127\.0\.0\.1:\d+',p.stdout.readline()).group(0)
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path='/usr/bin/chromium',args=['--no-sandbox'])
        page=browser.new_page(viewport={'width':1280,'height':960});errors=[]
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.goto(url);page.wait_for_function("document.querySelector('#done').textContent==='12/12'")
        assert page.locator('#providers .tile').count()==6 and page.locator('#agents .tile').count()==12
        assert page.locator('#spent').inner_text()=='36,000 tk'
        page.select_option('#scenario','ambiguous_dispatch');page.wait_for_function("document.querySelector('#freeze').textContent.includes('FROZEN')")
        assert page.locator('#held').inner_text()=='1,000 tk'
        page.screenshot(path=str(root/'reliability/desktop-preview.png'),full_page=True)
        page.set_viewport_size({'width':390,'height':844});page.select_option('#scenario','two_down');page.wait_for_function("document.querySelector('#done').textContent==='12/12'")
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        page.screenshot(path=str(root/'reliability/mobile-preview.png'),full_page=True)
        page.click('#replay');page.wait_for_function("document.querySelector('#done').textContent==='12/12'")
        assert not errors, errors
        browser.close()
        print('PASS: Chromium desktop, mobile no horizontal overflow, scenario switch, budget freeze, replay; no page errors.')
finally:
    p.terminate();p.wait(timeout=5)
