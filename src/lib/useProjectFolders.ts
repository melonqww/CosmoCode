import {useEffect,useLayoutEffect,useRef} from "react";
import {invoke} from "@tauri-apps/api/core";
import type {Dispatch,SetStateAction} from "react";
import type {Project} from "../types/workspace";
import {t} from "../i18n";
import { LatestSerialCheck } from "./latestSerialCheck";

const projectRootsKey=(projects:Project[])=>JSON.stringify([...new Set(projects.flatMap(project=>[project.rootPath,...(project.folderPaths??[])]).filter((path):path is string=>!!path))]);

export function useProjectFolders(projects:Project[],setProjects:Dispatch<SetStateAction<Project[]>>,setNotice:Dispatch<SetStateAction<string>>) {
  const roots=projectRootsKey(projects);
  const queue=useRef(new LatestSerialCheck());
  const currentRoots=useRef(roots);
  useLayoutEffect(()=>{currentRoots.current=roots;},[roots]);
  useEffect(()=>{
    if (!("__TAURI_INTERNALS__" in window)) return;
    let disposed=false;
    const check=()=>{
      queue.current.enqueue(async()=>{
        if(disposed||currentRoots.current!==roots)return;
        try {
          const status=await invoke<{missing:string[];errors:string[];superseded?:boolean}>("sync_project_folders",{roots:JSON.parse(roots)});
          if(disposed||currentRoots.current!==roots||status.superseded)return;
          if(status.missing.length){
            const missing=new Set(status.missing);
            setProjects(current=>projectRootsKey(current)!==roots?current:current.map(project=>{
              const paths=[...new Set([project.rootPath,...(project.folderPaths??[])].filter((path):path is string=>!!path))];
              if(!paths.some(path=>missing.has(path)))return project;
              const retained=paths.filter(path=>!missing.has(path));
              return {...project,rootPath:retained[0]??"",folderPaths:retained};
            }));
            setNotice(t("Недоступные папки отключены от проекта. Чаты сохранены.")+" "+status.missing.join(", "));
          } else if(status.errors.length) setNotice(t("Не удалось защитить папку проекта:")+" "+status.errors[0]);
        }catch(error){if(!disposed&&currentRoots.current===roots)setNotice(String(error));}
      });
    };
    check();const timer=window.setInterval(check,10000);window.addEventListener("focus",check);
    return()=>{disposed=true;queue.current.clear();window.clearInterval(timer);window.removeEventListener("focus",check);};
  },[roots,setProjects,setNotice]);
}
