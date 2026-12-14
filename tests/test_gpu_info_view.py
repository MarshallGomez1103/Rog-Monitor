import unittest
from rog_monitor.gpu_info_view import rows
from rog_monitor.i18n import Translator
try:
    from tests.test_tui_render import fixture_state,render
    from tests.test_app_orchestration import AppCase
except ModuleNotFoundError:
    from test_tui_render import fixture_state,render
    from test_app_orchestration import AppCase

class GpuView(unittest.TestCase):
    def test_zero_unsupported_state_and_sources_in_eight_languages(self):
        state=fixture_state();state.update(detail_view='gpu',detail_page=0)
        state['gpu']['info']={'state':'asleep','driver':{'supported':False,'value':'old'},
          'encoder':{'supported':True,'value':0,'unit':'%','source':'nvml:encoder'},
          'apis':{'opengl':{'supported':True,'value':{'renderer':'Fixture Intel','version':'4.6'}}}}
        for lang in ('es','en','fr','it','pt','zh','ja','ko'):
            t=Translator(lang);result={key:value for key,_,value,_ in rows(state,t)}
            self.assertEqual(result['encoder'],'0 %')
            self.assertEqual(result['driver'],t('gpu.info.unknown'))
            self.assertIn('Fixture Intel',result['opengl'])
            for page in range(3):
                state['detail_page']=page
                out=render(state,60,20,lang)
                self.assertLessEqual(len(out.splitlines()),20)
                self.assertNotIn('gpu.info.',out)
    def test_invalid_values_do_not_become_zero(self):
        for value in (None,True,float('nan'),-1,float('inf')):
            values={key:val for key,_,val,_ in rows({'gpu':{'info':{'encoder':{'supported':True,'value':value,'unit':'%'}}}},Translator('en'))}
            self.assertEqual(values['encoder'],'Not available')

class GpuKeys(AppCase):
    def test_gpu_detail_toggles_without_querying_apis(self):
        self.app.handle_key('u',{})
        self.assertEqual(self.app.detail_view,'gpu')
        self.app.handle_key('u',{})
        self.assertIsNone(self.app.detail_view)
