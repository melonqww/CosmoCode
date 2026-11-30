import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import JSZip from 'jszip';
const version='1.8.3';
const archiveUrl='https://github.com/ggml-org/whisper.cpp/releases/download/v'+version+'/whisper-bin-x64.zip';
const archiveSha='d824b1e37599f882b396e73f1ee0bfd5d0529f700314c48311dcbd00b803321d';
const sourceUrl='https://codeload.github.com/ggml-org/whisper.cpp/zip/refs/tags/v'+version;
const sourceSha='18901a03ed093a2563cb101be345c155d40fb904528c03a1b12e4315a0497f1d';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
async function verified(file,url,expected){let bytes=await readFile(file).catch(()=>null);if(!bytes){const response=await fetch(url,{signal:AbortSignal.timeout(300000)});if(!response.ok)throw Error('Whisper download failed: '+response.status);bytes=Buffer.from(await response.arrayBuffer());}if(sha(bytes)!==expected)throw Error('Whisper SHA-256 mismatch: '+file);await writeFile(file,bytes);return bytes;}
export async function prepareWhisper(){
 if(process.platform!=='win32'||process.arch!=='x64')throw Error('Current voice runtime requires Windows x64');
 const folder='tools/vendor/whisper',out='src-tauri/resources/whisper',legal='legal/whisper';
 await Promise.all([mkdir(folder,{recursive:true}),mkdir(out,{recursive:true}),mkdir(legal,{recursive:true})]);
 const [runtime,source]=await Promise.all([verified(folder+'/whisper-bin-x64.zip',archiveUrl,archiveSha),verified(folder+'/source.zip',sourceUrl,sourceSha)]);
 const [zip,src]=await Promise.all([JSZip.loadAsync(runtime),JSZip.loadAsync(source)]);
 const binaries=[];for(const name of ['whisper-cli.exe','whisper.dll','ggml.dll','ggml-base.dll','ggml-cpu.dll']){const entry=zip.file('Release/'+name);if(!entry)throw Error('Missing CPU binary: '+name);const bytes=await entry.async('nodebuffer');await writeFile(out+'/'+name,bytes);binaries.push({name,sha256:sha(bytes)});}
 const notices=[];for(const file of ['LICENSE','examples/miniaudio.h','examples/stb_vorbis.c']){const entry=src.file('whisper.cpp-'+version+'/'+file);if(!entry)throw Error('Missing upstream voice notice: '+file);const bytes=await entry.async('nodebuffer'),name=file.split('/').at(-1);await writeFile(legal+'/'+name,bytes);notices.push({file:'whisper/'+name,sha256:sha(bytes)});}
 const weightLicenseUrl='https://raw.githubusercontent.com/openai/whisper/v20250625/LICENSE';
 const weightLicense=await readFile(legal+'/Whisper-model-LICENSE').catch(async()=>{const response=await fetch(weightLicenseUrl,{signal:AbortSignal.timeout(60000)});if(!response.ok)throw Error('Missing Whisper model license');return Buffer.from(await response.arrayBuffer());});
 await writeFile(legal+'/Whisper-model-LICENSE',weightLicense);notices.push({file:'whisper/Whisper-model-LICENSE',sha256:sha(weightLicense),url:weightLicenseUrl});
 const provenance={version,mode:'upstream-cpu-binaries',platform:'windows-x64',archiveUrl,archiveSha256:archiveSha,sourceUrl,sourceSha256:sourceSha,binaries,notices,components:['whisper.cpp / ggml (MIT)','miniaudio (MIT option)','stb_vorbis (MIT option)'],excluded:['SDL2.dll','GPU runtimes','stream/server tools'],model:{name:'Whisper base (multilingual)',url:'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin',size:147951465,sha256:'60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe',license:'MIT',licenseUrl:weightLicenseUrl}};
 await writeFile('tools/whisper-provenance.json',JSON.stringify(provenance,null,2)+'\n');
 await writeFile(legal+'/README.md','# Local voice input\n\nWhisper.cpp '+version+' Windows x64 CPU binaries from the official upstream release.\nOnly whisper-cli and its whisper/ggml CPU DLLs are distributed. SDL2, GPU DLLs, server and streaming executables are excluded.\n\nWhisper.cpp/ggml: MIT; miniaudio and stb_vorbis: MIT options selected. Their upstream headers are preserved with full license texts.\nMultilingual Whisper base weights originate from OpenAI Whisper (MIT), converted to ggml by ggerganov. Weights download separately into user application data, with SHA-256 verification. They are not CosmoCode-trained weights.\n\nExact URLs and binary/archive/model checksums: tools/whisper-provenance.json. This records official binary provenance; it is not a claim of a locally reproduced upstream build.\n');
 console.log('Verified Whisper CPU runtime and notices prepared.');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await prepareWhisper();
