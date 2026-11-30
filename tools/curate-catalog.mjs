// Reviewed catalog changes. Retire library entries without deleting installed packages.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {json,resolveSkill} from './catalog-sources.mjs';
const read=async file=>JSON.parse(await readFile(file,'utf8'));
const write=(file,value)=>writeFile(file,JSON.stringify(value,null,2)+'\n');
let skills=await read('tools/skill-catalog.json'),mcps=await read('tools/mcp-catalog.json');
const retired=await read('tools/retired-catalog.json').catch(error=>{if(error.code==='ENOENT')return {skills:[],mcps:[]};throw error;});
const reasons={
 'writing-plans':'Требует отсутствующие скиллы выполнения планов Superpowers.',
 'brainstorming':'Связывает работу с отсутствующими субагентами и скиллами Superpowers.',
 'finishing-a-development-branch':'Предписывает специфическую очистку Git-веток и worktree; не подходит для общего каталога.',
 'marketing-psychology':'Слишком общий маркетинговый справочник; в каталоге оставлены навыки с конкретным результатом.',
 'marketing-ideas':'Пересекается с контент-стратегией и текстами; убран для сокращения похожих карточек.',
 'launch':'Узкий маркетинговый сценарий запуска продукта; пока снят с общего каталога.',
 'fetch':'Дублирует встроенное чтение ссылок и требует отдельного Python-окружения.',
 'markitdown':'Пересекается со встроенными документами; предварительная версия с тяжёлыми зависимостями.',
 'qdrant':'Требует отдельной модели эмбеддингов и сложного первого запуска; отложен до полноценной настройки.'
};
for(const kind of ['skills','mcps']){
 const current=kind==='skills'?skills:mcps;
 for(const row of current.filter(row=>reasons[row.id]))if(!retired[kind].some(old=>old.id===row.id))retired[kind].push({...row,retiredReason:reasons[row.id]});
 if(kind==='skills')skills=current.filter(row=>!reasons[row.id]);else mcps=current.filter(row=>!reasons[row.id]);
}
const additions=[
 {id:'crafting-effective-readmes',name:'README проекта',description:'Создание и обновление README под аудиторию проекта.',details:'Помогает описать установку, первый запуск и использование проекта, проверить документацию по реальным файлам.',capabilities:['Подбор структуры README','Проверка актуальности команд и примеров']},
 {id:'mermaid-diagrams',name:'Схемы Mermaid',description:'Код схем процессов, взаимодействий и архитектуры.',details:'Помогает подготовить Mermaid-код для Markdown и .mmd: схемы процессов, последовательности и связи данных. Встроенный просмотр диаграмм не требуется для создания исходника.',capabilities:['Схемы процессов и взаимодействий','Схемы данных и архитектуры']},
 {id:'react-useeffect',name:'Состояние и эффекты React',description:'Проверка useEffect и синхронизации состояния React.',details:'Помогает убрать лишние эффекты и производное состояние, выбрать обработчики событий и корректную очистку подписок.',capabilities:['Разбор лишних useEffect','Очистка подписок и запросов']}
];
for(const item of additions){
 if(skills.some(row=>row.id===item.id))continue;
 const source=await resolveSkill({...item,repository:'softaworks/agent-toolkit',folder:'skills/'+item.id,revision:'',license:'MIT',licenseSource:'LICENSE',author:'softaworks',keywords:item.id,files:[]});
 // Cache exact upstream bytes for native/hash/slash checks; never edit instructions.
 for(const file of source.files){const response=await fetch('https://raw.githubusercontent.com/'+source.repository+'/'+source.revision+'/'+file.source);if(!response.ok)throw Error('Fixture download failed');const target='tests/.skills-fixtures/'+source.id+'/'+file.path;await mkdir(target.slice(0,target.lastIndexOf('/')),{recursive:true});await writeFile(target,Buffer.from(await response.arrayBuffer()));}
 skills.push(source);
}
for(const entry of [
 {id:'blender',name:'Blender',repository:'ahujasid/mcp-for-blender',description:'Чтение сцены, моделирование и материалы в Blender.',requirements:'Нужен установленный Blender и включённое дополнение. Сервер и addon.py загрузятся вместе; дополнение устанавливается в Blender отдельно.',package:'mcp-for-blender',bin:'mcp-for-blender',license:'MIT'},
 {id:'time',name:'Время и часовые пояса',repository:'modelcontextprotocol/servers',description:'Точное текущее время и перевод между часовыми поясами.',requirements:'Работает локально после установки. Использует названия часовых поясов IANA, например Asia/Qyzylorda.',package:'mcp-server-time',bin:'mcp-server-time',license:'MIT'}
]){if(mcps.some(row=>row.id===entry.id))continue;const data=await json('https://pypi.org/pypi/'+entry.package+'/json');mcps.push({...entry,kind:'python',version:data.info.version,integrity:''});}
await write('tools/retired-catalog.json',retired);await write('tools/skill-catalog.json',skills);await write('tools/mcp-catalog.json',mcps);
console.log(JSON.stringify({skills:skills.length,mcps:mcps.length,retiredSkills:retired.skills.length,retiredMcps:retired.mcps.length}));
