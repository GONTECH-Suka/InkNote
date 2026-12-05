import { useEffect,useId,useRef,useState,type ReactNode } from 'react';
import { Icon,IconButton } from '../Icon';
import { SelectValue } from '../SelectValue';

export type AnnotationTool='select'|'pen'|'rect'|'highlight'|'crop'|'question'|'comment';
const icons={select:'move',pen:'edit',rect:'rectangle',highlight:'highlight',question:'help',comment:'comment',crop:'crop'} as const;
const names:Record<AnnotationTool,string>={select:'移动',pen:'画笔',rect:'画框',highlight:'高亮',question:'提问',comment:'批注',crop:'裁剪范围'};
const hints:Record<AnnotationTool,string>={select:'拖动已有标注',pen:'按住鼠标绘制',rect:'拖动绘制方框',highlight:'拖动添加高亮',question:'框选区域后填写问题',comment:'框选区域后填写批注',crop:'框选笔记使用的图片范围'};

export function MaterialAnnotationToolbar({tool,disabled,onTool,color,onColor,width,onWidth,zoom,zoomOptions,onZoom,undo,redo,canUndo,canRedo,canDelete,onDelete,onAddText,saveStatus}:{
  tool:AnnotationTool;disabled:boolean;onTool(tool:AnnotationTool):void;
  color:string;onColor(color:string):void;width:number;onWidth(width:number):void;
  zoom:number;zoomOptions:number[];onZoom(zoom:number):void;
  undo():void;redo():void;canUndo:boolean;canRedo:boolean;canDelete:boolean;onDelete():void;
  onAddText?(kind:'question'|'comment'):void;
  saveStatus?:ReactNode;
}){
  const [open,setOpen]=useState<'text'|'more'|null>(null),more=useRef<HTMLDivElement>(null),text=useRef<HTMLDivElement>(null),id=useId(),textId=useId();
  const drawing=['pen','rect','highlight'].includes(tool),extended=tool==='crop';
  useEffect(()=>{if(!open)return;const dismiss=(event:MouseEvent)=>{if(!(open==='text'?text:more).current?.contains(event.target as Node))setOpen(null);};document.addEventListener('mousedown',dismiss);return()=>document.removeEventListener('mousedown',dismiss);},[open]);
  function choose(next:AnnotationTool){
    const trigger=open==='text'?text:open==='more'?more:null;
    setOpen(null);onTool(next);trigger?.current?.querySelector('button')?.focus();
  }
  function add(kind:'question'|'comment'){setOpen(null);onAddText?.(kind);}
  return <div className="annotation-tools material-annotation-toolbar" aria-label="图片编辑工具">
    <div className="annotation-toolbar-main">
      <div className="annotation-tool-set" role="group" aria-label="标注工具">
        {(['select','pen','rect','highlight'] as const).map(value=><button key={value} className="annotation-tool-button" aria-label={names[value]} aria-pressed={tool===value} title={`${names[value]} · ${hints[value]}`} disabled={disabled} onClick={()=>choose(value)}><Icon name={icons[value]}/><span className="annotation-tool-label">{names[value]}</span></button>)}
        <div className="annotation-more annotation-text-menu" ref={text} onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node|null))setOpen(null);}} onKeyDown={event=>{
          if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setOpen(null);text.current?.querySelector('button')?.focus();}
        }}>
          <button className="annotation-tool-button" aria-label="问题与批注" aria-pressed={tool==='question'||tool==='comment'} aria-expanded={open==='text'} aria-controls={open==='text'?textId:undefined} title="整图说明与区域问题、批注" disabled={disabled} onClick={()=>setOpen(current=>current==='text'?null:'text')}><Icon name={tool==='comment'?'comment':'help'}/><span className="annotation-tool-label">问题与批注</span></button>
          {open==='text'&&<div className="annotation-more-options annotation-text-options" role="group" aria-label="问题与批注操作" id={textId}>
            <span className="annotation-menu-label">整张图片</span>
            <button disabled={disabled||!onAddText} onClick={()=>add('question')}><Icon name="help"/>添加整图问题</button>
            <button disabled={disabled||!onAddText} onClick={()=>add('comment')}><Icon name="comment"/>添加整图批注</button>
            <span className="annotation-menu-label">选定区域</span>
            <button disabled={disabled} aria-pressed={tool==='question'} onClick={()=>choose('question')}><Icon name="help"/>区域提问</button>
            <button disabled={disabled} aria-pressed={tool==='comment'} onClick={()=>choose('comment')}><Icon name="comment"/>区域批注</button>
          </div>}
        </div>
        <div className="annotation-more" ref={more} onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node|null))setOpen(null);}} onKeyDown={event=>{
          if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setOpen(null);more.current?.querySelector('button')?.focus();}
        }}>
          <button className="annotation-tool-button" aria-label="更多" aria-pressed={extended} aria-expanded={open==='more'} aria-controls={open==='more'?id:undefined} title={extended?names[tool]:'裁剪和删除标注'} disabled={disabled} onClick={()=>setOpen(current=>current==='more'?null:'more')}><Icon name={extended?icons[tool]:'more'}/><span className="annotation-tool-label">{extended?names[tool]:'更多'}</span></button>
          {open==='more'&&<div className="annotation-more-options" role="group" aria-label="更多标注工具" id={id}><button disabled={disabled} aria-pressed={tool==='crop'} onClick={()=>choose('crop')}><Icon name="crop"/>裁剪范围</button><button className="annotation-delete" disabled={disabled||!canDelete} onClick={()=>{setOpen(null);onDelete();}}><Icon name="trash"/>删除标注</button></div>}
        </div>
      </div>
      <div className="annotation-history" role="group" aria-label="标注历史"><IconButton icon="undo" label="撤销" title="撤销上一步标注" disabled={disabled||!canUndo} onClick={undo}/><IconButton icon="redo" label="重做" title="恢复刚撤销的标注" disabled={disabled||!canRedo} onClick={redo}/></div>
    </div>
    <div className="annotation-toolbar-options">
      <div className="annotation-style-settings" role="group" aria-label="标注样式">
        {drawing?<><input type="color" aria-label="标注颜色" title={tool==='highlight'?'高亮颜色':'线条颜色'} disabled={disabled} value={color} onChange={event=>onColor(event.target.value)}/>{tool!=='highlight'&&<label>线宽<select aria-label="线宽" value={width} disabled={disabled} onChange={event=>onWidth(Number(event.target.value))}><SelectValue/>{[2,4,8,12].map((value,index)=><option key={value} value={value}>{['细','中','粗','加粗'][index]}</option>)}</select></label>}</>:<span className="annotation-toolbar-hint" title={hints[tool]}>{hints[tool]}</span>}
      </div>
      {saveStatus}<label className="annotation-zoom-control">缩放<select aria-label="画布缩放" disabled={disabled} value={zoom} onChange={event=>onZoom(Number(event.target.value))}><SelectValue/>{zoomOptions.map(value=><option key={value} value={value}>{Math.round(value*100)}%</option>)}</select></label>
    </div>
  </div>;
}
