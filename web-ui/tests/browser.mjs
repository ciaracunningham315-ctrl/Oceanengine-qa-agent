// Run against the local demo. --updates needs an isolated database in its initial state.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const base = process.env.WEB_URL || 'http://127.0.0.1:5173';
const output = process.env.SCREENSHOT_DIR;
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: {width:1440,height:900} });
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(150_000);
  await page.goto(base);
  await page.getByRole('heading',{name:'今天想查什么？'}).waitFor();
  if (output) {
    await mkdir(output, {recursive:true});
    await page.screenshot({path:join(output, '知识问答首页.png')});
  }
  await page.getByRole('button',{name:/辨明项目/}).click();
  await page.getByText('待澄清项目',{exact:true}).waitFor();
  await page.locator('.choices button').filter({hasText:'本地推'}).click();
  await page.locator('.turn').nth(1).locator('.answer').waitFor();
  assert.equal(await page.getByRole('dialog', {name:'证据与轨迹'}).count(), 0, '问答默认保留完整阅读区域');
  await page.locator('.turn').nth(1).getByRole('button',{name:'本轮证据与轨迹'}).click();
  assert.ok(await page.locator('.cite').count()>0,'澄清续问返回可核对的引用');
  await page.locator('.cite summary').first().click();
  assert.ok((await page.locator('.cite[open] .excerpt .markdown').first().innerText()).length>12,'可展开真实片段');
  assert.ok(await page.locator('.timeline li').count()>1,'公开轨迹可见');
  if(output){
    await page.screenshot({path:join(output, '问答与引用.png')});
  }
  await page.keyboard.press('Escape');
  await page.getByRole('dialog',{name:'证据与轨迹'}).waitFor({state:'hidden'});
  await page.getByRole('combobox',{name:'演示角色'}).selectOption('ocean_ad_ops');
  assert.equal(await page.locator('.turn').count(),0,'身份切换清空旧回答');
  await page.getByRole('button',{name:'知识更新',exact:true}).click();
  await page.locator('.update-panel dd').filter({hasText:'初始版本'}).waitFor();
  if(process.argv.includes('--updates')){
    // Never roll back a pre-existing update.
    const versionButton = page.getByRole('button',{name:'应用更新',exact:true});
    await page.getByRole('button',{name:'复问当前规则'}).click();
    await page.locator('.diff section').first().waitFor();
    let changed=false;
    try {
      await versionButton.click();
      await page.getByRole('button',{name:'回退此更新'}).waitFor();
      changed=true;
      await page.getByRole('button',{name:'复问当前规则'}).click();
      await page.locator('.diff section').nth(1).waitFor();
      const samples=await page.locator('.diff section').allInnerTexts();
      assert.ok(samples[0].includes('sim:L2_MTG_01'),'旧回答引用前版');
      assert.ok(samples[1].includes('sim:UPD_01_v2'),'反馈生效后引用新版');
      if (output) {
        await page.mouse.move(0, 0);
        await page.screenshot({path:join(output, '闭环更新对比.png')});
      }
    } finally {
      if(changed){
        await page.getByRole('button',{name:'回退此更新'}).click();
        await page.locator('.update-panel dd').filter({hasText:'初始版本'}).waitFor();
      }
    }
    await page.getByText('录入项目资料',{exact:true}).click();
    await page.getByLabel('资料标题').fill('广告组交接簿浏览器验收');
    await page.getByLabel('纪要或讨论原文').fill('会议结论：巨量广告运营组确定，交接簿由当班运营在十九点前复核。');
    await page.getByRole('button',{name:'保存资料'}).click();
    const receipt = await page.locator('.ingest [role="status"]').innerText();
    assert.match(receipt,/已录入 .*ingested:/,'保存后返回可追踪文档编号');
  }
  await page.getByRole('button',{name:'新对话'}).click();
  await page.getByRole('combobox',{name:'演示角色'}).selectOption('general_ops');
  await page.getByRole('button',{name:/查看访问边界/}).click();
  await page.getByText('权限受限',{exact:true}).waitFor();
  await page.locator('.turn').last().getByRole('button',{name:'本轮证据与轨迹'}).click();
  assert.equal(await page.locator('.cite').count(),0,'未授权拒答无受限引用');
  assert.deepEqual(errors,[],'无浏览器运行时异常');
  console.log('PASS · 项目澄清与续问、证据引用、轨迹、身份隔离与 ACL 拒答'+(process.argv.includes('--updates')?'、知识更新比较及回退、私有资料录入':''));
} finally {await browser.close();}
