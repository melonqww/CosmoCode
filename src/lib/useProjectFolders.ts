import {useEffect,useRef} from "react";
import {invoke} from "@tauri-apps/api/core";
import type {Dispatch,SetStateAction} from "react";
import type {Project} from "../types/workspace";
import {t} from "../i18n";

export function useProjectFolders(projects:Project[],setProjects:Dispatch<SetStateAction<Project[]>>,setNotice:Dispatch<SetStateAction<string>>) {
  const roots=JSON.stringify([...new Set(projects.flatMap(project=>[project.rootPath,...(project.folderPaths??[])]).filter((path):path is string=>!!path))]);
  const queue=useRef(Promise.resolve());
  useEffect(()=>{
    if (!("__TAURI_INTERNALS__" in window)) return;
    let disposed=false;
    const check=()=>{
      queue.current=queue.current.catch(()=>{}).then(async()=>{
        if(disposed)return;
        try {
          const status=await invoke<{missing:string[];errors:string[]}>("sync_project_folders",{roots:JSON.parse(roots)});
          if(disposed)return;
          if(status.missing.length){
            const missing=new Set(status.missing);
            setProjects(current=>current.map(project=>{
              const paths=[...new Set([project.rootPath,...(project.folderPaths??[])].filter((path):path is string=>!!path))];
              if(!paths.some(path=>missing.has(path)))return project;
              const retained=paths.filter(path=>!missing.has(path));
              return {...project,rootPath:retained[0]??"",folderPaths:retained};
            }));
            setNotice(t("Недоступные папки отключены от проекта. Чаты сохранены.")+" "+status.missing.join(", "));
          } else if(status.errors.length) setNotice(t("Не удалось защитить папку проекта:")+" "+status.errors[0]);
        }catch(error){if(!disposed)setNotice(String(error));}
      });
    };
    check();const timer=window.setInterval(check,10000);window.addEventListener("focus",check);
    return()=>{disposed=true;window.clearInterval(timer);window.removeEventListener("focus",check);};
  },[roots,setProjects,setNotice]);
}
