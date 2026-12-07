const zone='America/Hermosillo';
const dayFormat=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'});
export function sonoraCashDay(instant=Date.now()){
 const parts=Object.fromEntries(dayFormat.formatToParts(new Date(instant)).filter(x=>x.type!=='literal').map(x=>[x.type,x.value]));
 const date=parts.year+'-'+parts.month+'-'+parts.day;
 // Sonora uses UTC−07:00 throughout the year.
 const start=new Date(date+'T00:00:00-07:00');
 return {date,timezone:zone,start:start.toISOString(),end:new Date(start.getTime()+86400000).toISOString()};
}
