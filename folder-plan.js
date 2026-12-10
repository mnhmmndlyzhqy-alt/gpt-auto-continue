(function(root){
  'use strict';
  const unsafe=/[<>:"\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
  const reserved=/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
  function goodName(name){
    return name.length>0 && name.length<=100 && name===name.trim() && !name.endsWith('.') &&
      name!=='.' && name!=='..' && !unsafe.test(name) && !reserved.test(name);
  }
  function parse(text){
    const lines=String(text||'').slice(-14000).split('\n').map(line=>line.trim());
    const roots=lines.filter(line=>line.startsWith('[[GAC_FOLDER:'));
    const rows=lines.filter(line=>line.startsWith('[[GAC_FILE:'));
    if(!roots.length && !rows.length)return null;
    const root=roots[0]?.match(/^\[\[GAC_FOLDER:([^\[\]/]+)\]\]$/)?.[1]?.trim();
    if(roots.length!==1 || !root || !goodName(root) || !rows.length || rows.length>32)return {invalid:true};
    const files=[];
    for(const row of rows){
      const match=row.match(/^\[\[GAC_FILE:([^\[\]|]+)\|([^\[\]|]+)\]\]$/);
      if(!match)return {invalid:true};
      const name=match[1].trim();
      const path=match[2].trim();
      const segments=path.split('/');
      if(!goodName(name)||name.includes('/')||path.length>170||segments.length>7||!segments.every(goodName))return {invalid:true};
      const fromExtension=name.match(/\.[^.]+$/)?.[0]?.toLowerCase();
      if(!fromExtension||!segments.at(-1).toLowerCase().endsWith(fromExtension))return {invalid:true};
      const lower=path.toLowerCase();
      if(files.some(file=>file.name.toLowerCase()===name.toLowerCase() || lower===file.path.toLowerCase() ||
          lower.startsWith(file.path.toLowerCase()+'/') || file.path.toLowerCase().startsWith(lower+'/')))return {invalid:true};
      files.push({name,path});
    }
    return {root,files};
  }

  function destinationMatches(actual,requested){
    const path=String(actual||'').replace(/\\/g,'/').toLowerCase();
    const target=requested.toLowerCase();
    return path.endsWith('/'+target) || path.replace(/ \(\d+\)(?=\.[^/.]+$)/,'').endsWith('/'+target);
  }

  root.GACFolderPlan=Object.freeze({parse,destinationMatches});
  if(typeof module==='object'&&module.exports)module.exports=root.GACFolderPlan;
})(globalThis);
