// @vitest-environment jsdom
import { act } from 'react';
import { expect,test } from 'vitest';
import { workbenchPage } from './support/workbench-page';
import type { CaptureBridge,CaptureCompleted } from '../src/shared/capture';

async function fill(host:HTMLElement,label:string,text:string){await act(async()=>{
  const field=host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,text);field.dispatchEvent(new Event('input',{bubbles:true}));
});}
async function select(host:HTMLElement,label:string,value:string){await act(async()=>{
  const field=host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;field.value=value;field.dispatchEvent(new Event('change',{bubbles:true}));
});}

test('right-click targets the selected sidebar row and can still open its note collections', async () => {
  const page = await workbenchPage();
  const notes = await page.api.notes.search({ query: 'Second' });
  if (!notes.ok) throw Error(notes.error.code);
  const secondId = notes.value.items[0].id;
  const requested: string[] = [];
  window.inknote.runtime.showNoteMenu = async ({ noteId }) => {
    requested.push(noteId);
    return { ok: true, value: 'collections' };
  };
  try {
    await page.open('First');
    const second = page.host.querySelector<HTMLButtonElement>('button.sidebar-note[title="Second"]')!;
    await act(async () => second.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })));
    expect(requested).toEqual([secondId]);
    expect(page.host.querySelector('[role="alertdialog"]')?.textContent).toContain('Second');
    expect(page.editor().state.doc.toString()).toBe('# First');
  } finally { await page.close(); }
});

test('search finds collection names and opening a matching collection lists its notes without using the collection name as a content query',async()=>{
  const p=await workbenchPage();try{
    const group=await p.api.collections.create({name:'数学课程'});if(!group.ok)throw Error('group');
    const notes=await p.api.notes.search({query:'First'});if(!notes.ok)throw Error('notes');
    await p.api.collections.updateMemberships({noteIds:[notes.value.items[0].id],changes:[{collectionId:group.value.id,included:true}]});
    await p.click('搜索笔记');await p.click('按修改日期筛选');await select(p.host,'修改日期范围','today');await p.click('应用日期筛选');
    await fill(p.host,'搜索笔记','数学');await p.wait(()=>Boolean(p.button('查看笔记集：数学课程')));
    expect(p.host.querySelectorAll('.list-item')).toHaveLength(0);
    await p.click('查看笔记集：数学课程');await p.wait(()=>p.host.querySelectorAll('.list-item').length===1);
    expect(p.host.querySelector('.list-item')?.getAttribute('title')).toBe('First');
    expect(p.host.querySelector<HTMLInputElement>('[aria-label="搜索笔记"]')!.value).toBe('');
    expect(p.host.querySelector<HTMLSelectElement>('[aria-label="笔记查看范围"]')!.value).toBe(group.value.id);
    expect(p.host.querySelector('.catalog-filter-summary')?.textContent).toContain('今天');
    await fill(p.host,'搜索笔记','Second');await p.wait(()=>p.host.querySelectorAll('.list-item').length===0);
  }finally{await p.close();}
});

test('a long collection list can be searched without losing selections outside the results',async()=>{
  const p=await workbenchPage();try{
    for(let n=1;n<=25;n++)await p.api.collections.create({name:`课程 ${String(n).padStart(2,'0')}`});
    await p.click('搜索笔记');await fill(p.host,'搜索笔记','First');await p.wait(()=>p.host.querySelectorAll('.list-item').length===1);
    await p.click('设置笔记集：First');
    await fill(p.host,'搜索笔记集','课程 25');
    expect(p.host.querySelectorAll('.collection-membership-row')).toHaveLength(1);
    await act(async()=>p.host.querySelector<HTMLInputElement>('[aria-label="归属笔记集：课程 25"]')!.click());
    await fill(p.host,'搜索笔记集','课程 01');
    await act(async()=>p.host.querySelector<HTMLInputElement>('[aria-label="归属笔记集：课程 01"]')!.click());
    await p.click('应用归属');await p.wait(()=>!p.host.querySelector('[role="alertdialog"]'));
    const notes=await p.api.notes.search({query:'First'});expect(notes.ok&&notes.value.items[0].collectionIds).toHaveLength(2);
  }finally{await p.close();}
});

test('create a collection, save a new note into it and switch back to all notes',async()=>{
  const p=await workbenchPage();try{
    await p.click('笔记集操作');await p.click('新建笔记集');expect(document.activeElement).toBe(p.host.querySelector('[aria-label="笔记集名称"]'));await fill(p.host,'笔记集名称','学习');await p.click('创建');
    await p.wait(()=>Boolean(p.host.querySelector('option')?.parentElement));
    const result=await p.api.collections.list({});if(!result.ok)throw Error(result.error.code);const group=result.value[0];
    await select(p.host,'笔记查看范围',group.id);await p.wait(()=>p.host.querySelectorAll('.list-item').length===0);
    await p.click('新建笔记');await act(async()=>p.editor().dispatch({changes:{from:0,insert:'# 集合中的新笔记'}}));await p.click('保存');
    await p.wait(()=>p.host.querySelectorAll('.list-item').length===1);
    const page=await p.api.notes.search({query:'',collectionId:group.id});expect(page.ok&&page.value.items[0].title).toBe('集合中的新笔记');
    await select(p.host,'笔记查看范围','all');await p.wait(()=>p.host.querySelectorAll('.list-item').length===3);
    expect(p.editor().state.doc.toString()).toContain('集合中的新笔记');
  }finally{await p.close();}
});

test('selecting the current list and then deleting a note keeps the bulk count accurate',async()=>{
  const p=await workbenchPage();try{
    await p.click('批量选择');
    await act(async()=>p.host.querySelector<HTMLInputElement>('[aria-label="选择当前列表全部笔记"]')!.click());
    expect(p.host.querySelector('main .basket-footer')?.textContent).toContain('已选择 2 篇笔记');
    await p.click('删除笔记：First');await p.click('确认删除');await p.wait(()=>p.host.querySelectorAll('.list-item').length===1);
    await p.wait(()=>p.host.querySelector('main .basket-footer')?.textContent?.includes('已选择 1 篇笔记')===true);
    await p.click('设置笔记集');expect(p.host.querySelector('.collection-selection-caption')?.textContent).toBe('Second');
  }finally{await p.close();}
});

test('a note can be added to multiple collections without opening it, and leaves the uncollected view',async()=>{
  const p=await workbenchPage();try{
    await p.api.collections.create({name:'学习'});await p.api.collections.create({name:'项目'});
    await p.click('搜索笔记');await fill(p.host,'搜索笔记','First');await p.wait(()=>p.host.querySelectorAll('.list-item').length===1);
    await p.click('设置笔记集：First');
    for(const name of ['学习','项目'])await act(async()=>p.host.querySelector<HTMLInputElement>(`[aria-label="归属笔记集：${name}"]`)!.click());
    await p.click('应用归属');await p.wait(()=>!p.host.querySelector('[role="alertdialog"]'));expect(p.host.querySelector('.cm-content')).toBeNull();
    await p.click('清空筛选');await select(p.host,'笔记查看范围','uncollected');await p.wait(()=>p.host.querySelectorAll('.list-item').length===1);
    expect(p.host.querySelector('.list-item')?.getAttribute('title')).toBe('Second');
  }finally{await p.close();}
});

test('an older keyword response cannot overwrite the latest search or date filter',async()=>{
  const p=await workbenchPage();const search=window.inknote.notes.search;let release=()=>{};let started=false;
  window.inknote.notes.search=async input=>{
    const result=await search(input);
    if(input.query==='First'){started=true;await new Promise<void>(resolve=>{release=resolve;});}
    return result;
  };
  try{
    await p.click('搜索笔记');await fill(p.host,'搜索笔记','First');await p.wait(()=>started);
    await fill(p.host,'搜索笔记','Second');await p.wait(()=>p.host.querySelectorAll('.list-item').length===1&&p.host.querySelector('.list-item')?.getAttribute('title')==='Second');
    await act(async()=>release());
    expect(p.host.querySelectorAll('.list-item')).toHaveLength(1);expect(p.host.querySelector('.list-item')?.getAttribute('title')).toBe('Second');
  }finally{release();window.inknote.notes.search=search;await p.close();}
});

test('a screenshot-created note inherits the active collection on returning to the workbench',async()=>{
  let completed:(event:CaptureCompleted)=>void=()=>{};
  const unavailable=async()=>{throw Error('not used by this OS completion test');};
  const capture:CaptureBridge={begin:unavailable,getSession:unavailable,confirm:unavailable,cancel:unavailable,finish:unavailable,onCompleted(callback){completed=callback;return()=>{};}};
  const p=await workbenchPage({capture});try{
    await p.click('笔记集操作');await p.click('新建笔记集');await fill(p.host,'笔记集名称','截图资料');await p.click('创建');await p.wait(()=>!p.host.querySelector('[role="alertdialog"]'));
    const groups=await p.api.collections.list({});if(!groups.ok)throw Error('groups');const group=groups.value[0];await select(p.host,'笔记查看范围',group.id);
    const draft=await p.api.drafts.open({intent:'create'});if(!draft.ok)throw Error('draft');
    await act(async()=>completed({materialId:crypto.randomUUID(),action:'draft',draftId:draft.value.id}));
    await p.wait(()=>Boolean(p.host.querySelector('.cm-content'))&&!p.button('保存').disabled);await p.click('保存');
    await p.wait(()=>p.host.querySelectorAll('.list-item').length===1);
    const page=await p.api.notes.search({query:'',collectionId:group.id});expect(page.ok&&page.value.items).toHaveLength(1);
  }finally{await p.close();}
});

test('bulk membership, rename and collection deletion preserve the underlying notes',async()=>{
  const p=await workbenchPage();try{
    for(const name of ['学习','项目']){await p.click('笔记集操作');await p.click('新建笔记集');await fill(p.host,'笔记集名称',name);await p.click('创建');await p.wait(()=>!p.host.querySelector('[role="alertdialog"]'));}
    await p.click('批量选择');
    for(const title of ['First','Second'])await act(async()=>p.host.querySelector<HTMLInputElement>(`[aria-label="选择笔记：${title}"]`)!.click());
    await p.click('设置笔记集');
    await act(async()=>p.host.querySelector<HTMLInputElement>('[aria-label="归属笔记集：学习"]')!.click());
    await p.click('应用归属');await p.wait(()=>!p.host.querySelector('[role="alertdialog"]'));
    expect(p.button('删除所选')).toBeUndefined();
    const groups=await p.api.collections.list({});if(!groups.ok)throw Error('groups');const learning=groups.value.find(g=>g.name==='学习')!;
    expect(learning.noteCount).toBe(2);
    await select(p.host,'笔记查看范围',learning.id);await p.wait(()=>p.host.querySelectorAll('.list-item').length===2);
    await p.click('笔记集操作');await p.click('管理笔记集');await p.click('重命名笔记集：学习');await fill(p.host,'笔记集名称','资料');await p.click('保存名称');
    await p.wait(()=>p.host.textContent?.includes('资料')===true&&!p.host.querySelector('[aria-label="笔记集名称"]'));
    await p.click('删除笔记集：资料');expect(p.host.querySelector('[role="alertdialog"]')?.textContent).toContain('笔记会保留');await p.click('删除笔记集');
    await p.wait(()=>p.host.querySelector<HTMLSelectElement>('[aria-label="笔记查看范围"]')?.value==='all');
    expect((await p.api.notes.search({query:''})).ok).toBe(true);await p.click('完成管理');
    await select(p.host,'笔记查看范围','uncollected');await p.wait(()=>p.host.querySelectorAll('.list-item').length===2);
  }finally{await p.close();}
});

test('date filtering combines with keywords, validates the range and can be cleared outside search',async()=>{
  const p=await workbenchPage();try{
    await p.click('搜索笔记');await fill(p.host,'搜索笔记','First');await p.wait(()=>p.host.querySelectorAll('.list-item').length===1);
    await p.click('按修改日期筛选');await select(p.host,'修改日期范围','custom');
    await fill(p.host,'修改开始日期','2000-02-02');await fill(p.host,'修改结束日期','2000-01-01');await p.click('应用日期筛选');
    expect(p.host.querySelector('[role="alert"]')?.textContent).toContain('结束日期不能早于开始日期');
    expect(p.host.querySelectorAll('.list-item')).toHaveLength(1);
    await fill(p.host,'修改开始日期','2000-01-01');await p.click('应用日期筛选');await p.wait(()=>p.host.querySelectorAll('.list-item').length===0);
    await p.click('笔记');expect(p.host.textContent).toContain('2000-01-01');expect(p.host.querySelector('.catalog-filter-summary')?.textContent).toContain('First');
    await p.click('清空筛选');await p.wait(()=>p.host.querySelectorAll('.list-item').length===2);
    await p.click('搜索笔记');await p.click('按修改日期筛选');await select(p.host,'修改日期范围','custom');
    await fill(p.host,'修改结束日期','2000-01-01');await p.click('应用日期筛选');await p.wait(()=>p.host.querySelectorAll('.list-item').length===0);
    expect(p.host.querySelector('.sidebar-empty p')?.textContent).toBe('没有找到匹配的笔记');
    await p.click('按修改日期筛选');await fill(p.host,'修改开始日期','1970-01-01');await fill(p.host,'修改结束日期','');await p.click('应用日期筛选');
    await p.wait(()=>p.host.querySelectorAll('.list-item').length===2);expect(p.host.querySelector('.catalog-error')).toBeNull();
  }finally{await p.close();}
});
