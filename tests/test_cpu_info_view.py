import unittest
from rog_monitor.cpu_info_view import rows
from rog_monitor.i18n import Translator
try:
    from tests.test_tui_render import fixture_state, render
    from tests.test_app_orchestration import AppCase
except ModuleNotFoundError:
    from test_tui_render import fixture_state, render
    from test_app_orchestration import AppCase

class CpuDetailView(unittest.TestCase):
    def test_truthful_rows_with_sources_and_unknown_firmware_in_eight_languages(self):
        state=fixture_state()
        state['cpu']['info']={'model':'Fixture CPU','physical_cores':4,'logical_cpus':8,
          'cache_totals_kib':{'l3':8192},'virtualization':{'supported':True,'nested':False},
          'source':{'physical_cores':'sysfs:topology'}}
        for lang in ('es','en','fr','it','pt','zh','ja','ko'):
            t=Translator(lang);items={key:(label,value,source) for key,label,value,source in rows(state,t)}
            self.assertEqual(items['physical_cores'][1: ],('4','sysfs:topology'))
            self.assertEqual(items['l3'][1],'8 MiB')
            self.assertEqual(items['virtualization_firmware'][1],t('cpu.info.unknown'))
            self.assertEqual(items['virtualization_supported'][1],t('cpu.info.yes'))
            self.assertEqual(items['virtualization_nested'][1],t('cpu.info.no'))
            state['detail_view']='cpu'
            output=render(state,120,lang=lang)
            self.assertIn('Fixture CPU',output)
            self.assertNotIn('cpu.info.',output)
    def test_small_terminal_pages_detail_without_clipping(self):
        state=fixture_state()
        state.update(detail_view='cpu',detail_page=0)
        for lang in ('es','en','fr','it','pt','zh','ja','ko'):
            state['detail_page']=0
            first=render(state,60,20,lang)
            self.assertLessEqual(len(first.splitlines()),20,lang)
            state['detail_page']=1
            second=render(state,60,20,lang)
            self.assertLessEqual(len(second.splitlines()),20,lang)
            self.assertIn(Translator(lang)('cpu.info.virtualization_nested'),second)

    def test_absent_info_null_and_zero_are_not_interchanged(self):
        state={'cpu':{'info':{'performance_cores':0,'base_ghz':0,'cache_totals_kib':{'l1d':0}}},'sys':{}}
        result={key:value for key,_,value,_ in rows(state,Translator('en'))}
        self.assertEqual(result['performance_cores'],'0')
        self.assertEqual(result['logical_cpus'],'Not available')
        self.assertEqual(result['base_ghz'],'0.00 GHz')
        self.assertEqual(result['l1d'],'0 KiB')

class DetailKeys(AppCase):
    def test_info_toggles_and_escape_closes_without_sampling(self):
        self.app.detail_view=None
        self.app.handle_key('i',{})
        self.assertEqual(self.app.detail_view,'cpu')
        self.app.handle_key(']',{})
        self.assertEqual(self.app.detail_page,1)
        self.app.handle_key('[',{})
        self.assertEqual(self.app.detail_page,0)
        self.app.handle_key('i',{})
        self.assertIsNone(self.app.detail_view)
        self.app.handle_key('i',{})
        self.app.handle_key('\x1b',{})
        self.assertIsNone(self.app.detail_view)
