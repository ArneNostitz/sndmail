from PIL import Image
import os
O='../public/shots';os.makedirs(O,exist_ok=True)
C={'app':('full1',0,0,1360,880),
'clean-1':('clean0',240,28,756,420),'clean-2':('unsub1',240,28,756,420),'clean-3':('clean1',240,28,756,420),'clean-4':('clean2',240,28,756,420),'clean-5':('clean3',240,28,756,420),'clean-6':('clean4',240,28,756,420),
'label-1':('label1',240,170,756,420),'label-2':('label2',240,170,756,420),'label-3':('label3',240,170,756,420),
'task-1':('full1',580,66,780,436),'task-2':('tasks1',240,48,756,420),'task-3':('tasks2',240,48,756,420),'task-4':('tasks3',240,48,756,420),'task-5':('tasks4',240,48,756,420),
'code':('code1',580,48,600,340),'helper':('helper1',238,428,680,100),
'sender-1':('list1',240,48,756,420),'sender-2':('sender2',580,48,780,433),'sender-3':('sender1',580,390,780,433),
'chat':('chat1',580,48,780,560),'alias':('alias1',0,0,620,344),
'keys-1':('keys1',228,262,716,398),'keys-2':('keys2',228,262,716,398),'keys-3':('keys3',228,262,716,398)}
t=0
for k,(f,x,y,w,h) in C.items():
    im=Image.open(f'f-{f}.png').convert('RGB').crop((2*x,2*y,2*(x+w),2*(y+h)))
    im.save(f'{O}/{k}.webp',quality=78,method=6);t+=os.path.getsize(f'{O}/{k}.webp')
print(t//1024,'KB')
