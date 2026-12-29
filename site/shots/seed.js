// Made-up mail for the homepage pictures. Every domain ends in .example.
const NOW=new Date('2027-03-09T10:47:00+01:00').getTime()/1000|0;
const D=(days,h,m)=>{const d=new Date('2027-03-09T00:00:00+01:00').getTime()/1000;return d-days*86400+h*3600+m*60};
const ME='me@mara.example', WORK='mara@nord.example';
const p=s=>s.split('\n\n').map(x=>`<p style="margin:0 0 14px">${x}</p>`).join('');
const wrap=h=>`<div style="font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55;color:#1f2937">${h}</div>`;
const shop=(name,color,head,sub,btn,items)=>`<div style="background:#f6f3ee;padding:26px;font-family:Helvetica,Arial,sans-serif"><div style="max-width:560px;margin:auto;background:#fff;border-radius:10px;overflow:hidden"><div style="background:${color};color:#fff;padding:34px 34px 38px"><div style="font-size:15px;font-weight:700;letter-spacing:.04em">${name}</div><div style="font-size:34px;font-weight:700;line-height:1.1;margin-top:26px">${head}</div><div style="font-size:16px;margin-top:12px;opacity:.9">${sub}</div></div><div style="padding:26px 34px;color:#333;font-size:15px;line-height:1.55">${items}<div style="margin-top:20px"><span style="display:inline-block;background:${color};color:#fff;padding:12px 22px;border-radius:6px;font-weight:700">${btn}</span></div></div></div></div>`;
// id, acct, subject, from, addr, date, unread, labels, opts, messages[]
const T=[];
const t=(id,acct,subject,labels,msgs,o={})=>T.push({id,acct,subject,labels,msgs,...o});
const A='a1',B='a2';
const to=(a)=>a===A?`Mara Winter <${ME}>`:`Mara Winter <${WORK}>`;
const m=(name,addr,date,body,o={})=>({name,addr,date,body,...o});
const mine=(a,to_,date,body)=>({name:'Mara Winter',addr:a===A?ME:WORK,date,body,to:to_,mine:1});

t('anna',B,'Spring workshop: room and catering',['INBOX','lbl-event'],[
 m('Anna Lindqvist','anna@hafenhaus.example',D(1,16,5),wrap(p('Hi Mara,\n\nwe have two rooms free in the week of 22 March. The big one has daylight and seats forty. Shall I hold it for you?\n\nAnna'))),
 mine(B,'Anna Lindqvist <anna@hafenhaus.example>',D(1,17,20),wrap(p('Hi Anna, the big one please! We will be about thirty people.\n\nMara'))),
 m('Anna Lindqvist','anna@hafenhaus.example',D(0,10,31),wrap(p('Hi Mara,\n\nthe big room is yours on 24 March, from nine in the morning.\n\nCould you send me the final guest list by Friday? The kitchen also needs to know about allergies, a short note is enough.\n\nThe projector stays in the room, so just bring a cable. Parking is behind the house, the code for the gate comes the day before.\n\nSee you soon,\nAnna'.replace('\nAnna','<br>Anna')))),
],{unread:1,att:[['Floor plan.pdf','application/pdf',412000],['Menu.pdf','application/pdf',188000]]});
t('code',A,'Your sign-in code',['INBOX'],[m('Riverside Library','no-reply@riverside-library.example',D(0,10,46),wrap(`<p style="margin:0 0 14px">Hello Mara,</p><p style="margin:0 0 14px">your sign-in code for the library is:</p><p style="font-size:34px;font-weight:700;letter-spacing:.14em;margin:18px 0">481920</p><p style="margin:0 0 14px">It works for ten minutes. If you did not ask for it, you can ignore this email.</p>`))],{unread:1});
const theo=(id,s,d,b,o)=>t(id,B,s,['INBOX','lbl-design'],b,o);
theo('theo1','Poster, second draft',0,[
 m('Theo Park','theo@parkdrucke.example',D(0,9,52),wrap(p('Draft two is attached. I went with the green one and gave the date more room.\n\nIf you are happy, I can print on Thursday.\n\nTheo')))],{unread:1,att:[['Poster-green.pdf','application/pdf',2400000]]});
t('theo2',B,'Colours for the poster',['INBOX','lbl-design'],[
 m('Theo Park','theo@parkdrucke.example',D(4,11,10),wrap(p('Hi Mara, here are three colour ideas. My favourite is the second one, but the green is close.\n\nTheo'))),
 mine(B,'Theo Park <theo@parkdrucke.example>',D(4,12,2),wrap(p('Can we see it in green? The room has a lot of wood.'))),
 m('Theo Park','theo@parkdrucke.example',D(4,15,20),wrap(p('Green it is. Give me until Tuesday.\n\nTheo'))),
],{att:[['Colour ideas.pdf','application/pdf',960000]]});
t('theo3',B,'Printing on recycled paper',['INBOX','lbl-design'],[
 m('Theo Park','theo@parkdrucke.example',D(12,14,30),wrap(p('The recycled paper is here and it takes colour really well. I kept a few sheets for you.\n\nTheo'))),
],{att:[['Paper samples.jpg','image/jpeg',1800000],['Price list 2027.pdf','application/pdf',120000]]});
t('bank',A,'Your March statement is ready',['INBOX','lbl-money'],[m('Nordbank','service@nordbank.example',D(0,8,15),wrap(p('Dear Mara Winter,\n\nyour statement for the account ending in 4402 is ready in online banking.\n\nYour Nordbank team')))],{});
t('train',A,'Your tickets to Hamburg',['INBOX','lbl-travel'],[m('Railway Direct','tickets@railway-direct.example',D(0,7,40),wrap(p('Good morning,\n\nhere are your tickets for Tuesday, 23 March. Departure 8:02 from platform 7, seat 45 in coach 12.\n\nHave a good trip!')))],{star:1,att:[['Tickets.pdf','application/pdf',96000]]});
const sig='<p style="margin:0">--</p><p style="margin:0 0 10px;color:#6b7280;font-size:13px"><b>Nora Brandt</b><br>Brandt Werk, wood and metal<br>Beispielweg 12, 12345 Musterstadt<br>Phone +49 40 66969 012</p><p style="color:#9ca3af;font-size:11px">This email may contain confidential information. If you are not the right recipient, please delete it. Please think of the trees before printing.</p>';
const q=(when,who,...l)=>`<p style="margin:12px 0 6px">On ${when}, ${who} wrote:</p><blockquote style="margin:0 0 0 6px;padding-left:12px;border-left:2px solid #d1d5db;color:#6b7280">${l.map(x=>`<p style="margin:0 0 8px">${x}</p>`).join('')}</blockquote>`;
t('chat',A,'Bikes this weekend?',['INBOX'],[
 m('Nora Brandt','nora@brandtwerk.example',D(1,12,4),wrap(p('The weather looks perfect. Bikes on Sunday?')+sig)),
 mine(A,'Nora Brandt <nora@brandtwerk.example>',D(1,12,9),wrap(p('Yes! Lake or river?')+q('Mon, 8 Mar 2027 at 12:04','Nora Brandt','The weather looks perfect. Bikes on Sunday?'))),
 m('Nora Brandt','nora@brandtwerk.example',D(1,12,30),wrap(p('River. There is a bakery on the way with very good plum cake.')+sig+q('Mon, 8 Mar 2027 at 12:09','Mara Winter','Yes! Lake or river?'))),
 mine(A,'Nora Brandt <nora@brandtwerk.example>',D(1,12,41),wrap(p('Sold. I will pump up the tyres.')+q('Mon, 8 Mar 2027 at 12:30','Nora Brandt','River. There is a bakery on the way with very good plum cake.'))),
 m('Nora Brandt','nora@brandtwerk.example',D(1,18,2),wrap(p('We start at ten, at the old bridge.')+sig+q('Mon, 8 Mar 2027 at 12:41','Mara Winter','Sold. I will pump up the tyres.','On Mon, 8 Mar 2027 at 12:30, Nora Brandt wrote:','River. There is a bakery on the way with very good plum cake.'))),
]);
t('jonas',A,'Dinner on Saturday?',['INBOX'],[
 m('Jonas Weber','jonas@weberei.example',D(1,19,12),wrap(p('We are cooking on Saturday, and there is far too much pasta for two. Are you in?\n\nJonas'))),
 mine(A,'Jonas Weber <jonas@weberei.example>',D(1,20,3),wrap(p('Always. I will bring dessert.'))),
]);
for(let i=0;i<9;i++)t('news'+i,A,['48 hours: 20% off everything','New lamps are here','Last chance: spring sale','Your basket misses you','Free delivery this weekend','Chairs, chairs, chairs','We picked these for you','The sale goes on','Welcome to Lumenhaus'][i],['INBOX'],[m('Lumenhaus','news@lumenhaus.example',D(i?i*3+1:1,9,0+i),shop('LUMENHAUS','#b4532a',['20% off everything','New lamps are here','Last chance','You forgot something','Free delivery','Take a seat','Picked for you','One more week','Welcome'][i],'Only until Thursday, in all our shops and online.','Shop the sale','Bright ideas for dark corners: table lamps, floor lamps and the small ones you clip on a shelf. The discount is taken off at the checkout.'),{unsub:1})],{unread:i<3});
t('lena',B,'Invoice 2027-014',['INBOX','lbl-money'],[m('Lena Hofer','lena@hofer-ton.example',D(2,15,44),wrap(p('Dear Mara,\n\nplease find the invoice for the sound equipment attached. Payment within 14 days is fine.\n\nBest wishes\nLena')))],{att:[['Invoice 2027-014.pdf','application/pdf',74000]]});
t('sofa',A,'Your delivery on Thursday, between 8 and 10',['INBOX','lbl-home'],[m('Moebel Lindner','lieferung@moebel-lindner.example',D(3,13,20),wrap(p('Hello Mara Winter,\n\nour drivers will be with you on Thursday between 8 and 10 in the morning. They will call half an hour before.')))]);
t('yoga',A,'Class moved to 18:30',['INBOX'],[m('Studio Sonne','hallo@studio-sonne.example',D(3,10,2),wrap(p('Hello everyone, tomorrow we start at 18:30 instead of 18:00.')))]);
t('kira',B,'Photos from the last event',['INBOX','lbl-event'],[m('Kira Mendes','kira@kiramendes.example',D(5,17,8),wrap(p('The photos are done, forty in total. Use whatever you like.\n\nKira')))],{star:1});
const labels=[['lbl-event','Workshop','#fde68a','#78350f'],['lbl-design','Design','#c7d2fe','#312e81'],['lbl-money','Money','#bbf7d0','#14532d'],['lbl-travel','Travel','#bae6fd','#0c4a6e'],['lbl-home','Home','#fecdd3','#881337']];
const strip=h=>h.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();
module.exports=(db)=>{
 const ins=(tb,o)=>{const k=Object.keys(o);db.prepare(`INSERT OR REPLACE INTO ${tb}(${k}) VALUES(${k.map(()=>'?')})`).run(...k.map(x=>o[x]))};
 for(const [id,email,name,color] of [[A,ME,'Private','sky'],[B,WORK,'Studio Nord','amber']]){
  ins('accounts',{id,email,display_name:name,provider:'gmail_api',access_token:id+'tok',refresh_token:'x',token_expires_at:NOW+9e7,color,is_active:1,history_id:'1',last_sync_at:NOW,avatar_url:null});
  ['INBOX','SENT','DRAFT','TRASH','SPAM','STARRED','UNREAD'].forEach((l,i)=>ins('labels',{id:l,account_id:id,name:l,type:'system',sort_order:i}));
  labels.forEach(([l,n,bg,fg],i)=>ins('labels',{id:l,account_id:id,name:n,type:'user',color_bg:bg,color_fg:fg,sort_order:i}));
 }
 [[A,ME,'Mara Winter',1],[A,'hello@mara.example','Mara Winter',0],[A,'shop@mara.example','Mara Winter',0],[B,WORK,'Mara Winter',1],[B,'events@nord.example','Studio Nord Events',0]].forEach(([a,e,n,pr],i)=>ins('send_as_aliases',{id:'s'+i,account_id:a,email:e,display_name:n,is_primary:pr,is_default:pr,verification_status:'accepted'}));
 const S={thread_view_mode:process.env.VIEW||'classic',theme:process.env.THEME||'light',unified_inbox:'true',active_account_id:A,time_format:'24h',mark_as_read_behavior:'manual',email_list_width:'340',color_theme:process.env.COLOR||'sky',notifications_enabled:'false',details_pane_visible:process.env.DETAILS||'false',inbox_view_mode:'unified',mail_width:'full',google_client_id:'1234567890-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com',delete_scope:'conversation'};
 for(const k in S)ins('settings',{key:k,value:S[k]});
 for(const th of T){
  const last=th.msgs[th.msgs.length-1];
  ins('threads',{id:th.id,account_id:th.acct,subject:th.subject,snippet:strip(last.body).slice(0,140),last_message_at:last.date*1000,message_count:th.msgs.length,is_read:th.unread?0:1,is_starred:th.star?1:0,has_attachments:th.att?1:0});
  for(const l of [...th.labels,...(th.unread?['UNREAD']:[]),...(th.star?['STARRED']:[]),...(th.msgs.some(x=>x.mine)?['SENT']:[])])ins('thread_labels',{thread_id:th.id,account_id:th.acct,label_id:l});
  th.msgs.forEach((x,i)=>{const mid=th.id+'-'+i;const isLast=x===last;
   ins('messages',{id:mid,account_id:th.acct,thread_id:th.id,from_address:x.addr,from_name:x.name,to_addresses:x.to||to(th.acct),subject:(i?'Re: ':'')+th.subject,snippet:strip(x.body).slice(0,140),date:x.date*1000,internal_date:x.date*1000,is_read:th.unread&&isLast?0:1,body_html:x.body,body_text:strip(x.body),body_cached:1,message_id_header:`<${mid}@mail.example>`,sent_by_me:x.mine?1:0,in_sent:x.mine?1:0,
    list_unsubscribe:x.unsub?'<https://lumenhaus.example/u/1>':null,list_unsubscribe_post:x.unsub?'List-Unsubscribe=One-Click':null,auth_results:x.mine?null:JSON.stringify({spf:{result:'pass'},dkim:{result:'pass'},dmarc:{result:'pass'},aggregate:'pass'})});
   if(isLast&&th.att)th.att.forEach(([f,mt,s],j)=>ins('attachments',{id:mid+'-f'+j,message_id:mid,account_id:th.acct,filename:f,mime_type:mt,size:s,is_inline:0,imap_part_id:String(j+2)}));
  });
  ins('thread_categories',{account_id:th.acct,thread_id:th.id,category:'Primary'});
 }
 const anc=(text,pre,suf,mid)=>{const x=s=>s.replace(/\s+/g,'');return JSON.stringify({text,exact:x(text),prefix:x(pre).slice(-32),suffix:x(suf).slice(0,32),rfcMessageId:`<${mid}@mail.example>`})};
 const task=(id,title,due,pr,th,mid,a,o={})=>ins('tasks',{id,account_id:th?T.find(x=>x.id===th).acct:A,title,priority:pr,due_date:due,due_has_time:0,thread_id:th||null,thread_account_id:th?T.find(x=>x.id===th).acct:null,sort_order:+id.slice(1),source_message_id:mid||null,source_anchor:a||null,tags_json:'[]',kind:'task',...o});
 task('k1','Send Anna the guest list',D(-3,0,0),'high','anna','anna-2',anc('Could you send me the final guest list by Friday?','from nine in the morning.','The kitchen also needs to know','anna-2'));
 task('k2','Collect allergies for the kitchen',D(-3,0,0),'none','anna','anna-2',anc('The kitchen also needs to know about allergies','the final guest list by Friday?',', a short note is enough.','anna-2'));
 task('k3','Approve the green poster',D(-1,0,0),'medium','theo1','theo1-0',anc('If you are happy, I can print on Thursday.','gave the date more room.','Theo','theo1-0'));
 if(0)task('k4','Pay invoice 2027-014',D(-9,0,0),'none','lena','lena-0');
 task('k5','Buy dessert for Saturday',D(-4,0,0),'low','jonas','jonas-1',null);
 if(0)task('k6','Renew library card',D(0,0,0),'none',null);
};
if(process.env.NOWONLY)console.log(NOW);
