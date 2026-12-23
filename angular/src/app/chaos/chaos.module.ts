import {NgModule} from '@angular/core';
import {CommonModule} from '@angular/common';
import {FormsModule} from '@angular/forms';
import {ChaosComponent} from './chaos-page/chaos.component';
import {ChaosRoutingModule} from './chaos-routing.module';

@NgModule({
  imports: [CommonModule, FormsModule, ChaosRoutingModule],
  declarations: [ChaosComponent]
})
export class ChaosModule {
}
