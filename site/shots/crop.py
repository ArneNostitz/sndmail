from PIL import Image
import os
O='../public/shots';os.makedirs(O,exist_ok=True)
L=(240,48,756,420);M=(580,48,780,433)
C={'app-1':('full0',0,0,1360,880),'app-2':('full1',0,0,1360,880),
**{f'clean-{i+1}':(f'clean{i}',240,28,756,420) for i in range(6)},
**{f'label-{i+1}':(f'label{i}',240,170,756,420) for i in range(4)},
'task-1':('full0',580,54,780,433),'task-2':('full1',580,54,780,433),
**{f'task-{i+2}':(f'tasks{i}',)+L for i in range(1,5)},
'code-1':('code1',580,48,600,333),'code-2':('code2',580,48,600,333),'helper':('helper1',238,428,680,100),
'sender-1':('list0',)+L,'sender-2':('list1',)+L,'sender-3':('sender1',580,360,780,433),'sender-4':('sender2',)+M,
'chat-1':('chat0',580,425,780,433),'chat-2':('chat0',)+M,'chat-3':('chat1',)+M,'chat-4':('chat2',580,165,780,433),
**{f'alias-{i+1}':(f'alias{i}',0,0,620,344) for i in range(3)},
**{f'keys-{i}':(f'keys{i}',228,262,716,398) for i in (1,2,3)}}
t=0
for k,(f,x,y,w,h) in C.items():
    im=Image.open(f'f-{f}.png').convert('RGB').crop((2*x,2*y,2*(x+w),2*(y+h)))
    im.save(f'{O}/{k}.webp',quality=78,method=6);t+=os.path.getsize(f'{O}/{k}.webp')
print(t//1024,'KB')
